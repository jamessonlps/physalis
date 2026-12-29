import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import type { S3DestinationConfig } from '@physalis/contracts';
import { closedPortEndpoint, startBogusS3Server, startMultipartFaultServer, startSilentServer, startTestS3 } from '@physalis/testing';
import type { MultipartFault, RunningFaultServer, RunningTestS3 } from '@physalis/testing';
import { AwsClient } from 'aws4fetch';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BackupError } from '../errors.ts';
import { S3Destination } from './s3-destination.ts';

let s3: RunningTestS3;
let bogus: RunningFaultServer;
let silent: RunningFaultServer;
let closedEndpoint: string;
let dir: string;

beforeAll(async () => {
  [s3, bogus, silent, closedEndpoint] = await Promise.all([startTestS3(), startBogusS3Server(), startSilentServer(), closedPortEndpoint()]);
  dir = await mkdtemp(join(tmpdir(), 'physalis-backup-s3-'));
}, 120_000);

afterAll(async () => {
  await Promise.all([s3.stop(), bogus.stop(), silent.stop(), rm(dir, { recursive: true, force: true })]);
});

let prefix: string;

beforeEach(() => {
  prefix = `tests/${randomBytes(4).toString('hex')}/`;
});

function config(overrides: Partial<S3DestinationConfig> = {}): S3DestinationConfig {
  return { endpoint: s3.endpoint, region: s3.region, bucket: s3.bucket, prefix, forcePathStyle: true, ...s3.app, ...overrides };
}

async function localFile(size: number): Promise<{ path: string; bytes: Buffer; sha256: string }> {
  const bytes = randomBytes(size);
  const path = join(dir, `local-${randomBytes(4).toString('hex')}`);
  await writeFile(path, bytes);
  return { path, bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function caught(work: () => Promise<unknown>): Promise<BackupError> {
  try {
    await work();
  } catch (error) {
    if (error instanceof BackupError) return error;
    throw error;
  }
  throw new Error('the operation should have failed');
}

const NAME = 'physalis-daily-20261110T030000Z-a1b2.phsbk';

describe('S3Destination against a real S3 server', () => {
  it('[backup:s3-round-trip] writes in a single PUT, lists, reads checking the sha256 and deletes', async () => {
    const destination = new S3Destination(config());
    const file = await localFile(3 * 1024 * 1024 + 17);
    await expect(destination.put(NAME, file.path)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
    expect(await destination.list()).toEqual([{ name: NAME, sizeBytes: file.bytes.length }]);

    const output = join(dir, 'read');
    await expect(destination.get(NAME, output)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
    expect((await readFile(output)).equals(file.bytes)).toBe(true);
    await expect(destination.get(NAME, join(dir, 'verified'), { expectedSha256: file.sha256 })).resolves.toMatchObject({ sha256: file.sha256 });

    const wrong = await caught(() => destination.get(NAME, join(dir, 'wrong'), { expectedSha256: 'f'.repeat(64) }));
    expect(wrong.code).toBe('checksum_mismatch');
    expect((await readdir(dir)).filter((name) => name.startsWith('wrong'))).toEqual([]);

    await destination.delete(NAME);
    await destination.delete(NAME);
    expect(await destination.list()).toEqual([]);
  });

  it('[backup:missing-object-s3] get of a nonexistent name on the real server gives backup_not_found and leaves no file', async () => {
    const destination = new S3Destination(config());
    const missing = await caught(() => destination.get(NAME, join(dir, 'absent')));
    expect(missing.code).toBe('backup_not_found');
    expect((await readdir(dir)).filter((name) => name.startsWith('absent'))).toEqual([]);
  });

  it('[backup:s3-paginated-list] lists more objects than one page, only the ones under the prefix', async () => {
    const destination = new S3Destination(config(), { listPageSize: 3 });
    const file = await localFile(10);
    const names = Array.from({ length: 8 }, (_, index) => `physalis-manual-20261110T03000${String(index)}Z-a1b2.phsbk`);
    for (const name of names) await destination.put(name, file.path);
    await new S3Destination(config({ prefix: `${prefix}sub/` })).put('inside-the-subfolder.phsbk', file.path);
    await new S3Destination(config({ prefix: `other-${prefix}` })).put('from-another-prefix.phsbk', file.path);

    const listed = await destination.list();
    expect(listed.map((object) => object.name)).toEqual(names);
    expect(listed.every((object) => object.sizeBytes === 10)).toBe(true);
  });

  it('[backup:s3-wrong-credential] wrong access key or secret give invalid_credentials', async () => {
    for (const credentials of [{ secretAccessKey: randomBytes(24).toString('base64url') }, { accessKeyId: 'AKUNKNOWN' }]) {
      const destination = new S3Destination(config(credentials));
      await expect(destination.check()).resolves.toEqual({ ok: false, code: 'invalid_credentials' });
      expect((await caught(() => destination.list())).code).toBe('invalid_credentials');
    }
  });

  it('[backup:s3-missing-bucket] a bucket that does not exist gives bucket_not_found', async () => {
    const destination = new S3Destination(config({ bucket: `does-not-exist-${randomBytes(4).toString('hex')}` }));
    await expect(destination.check()).resolves.toEqual({ ok: false, code: 'bucket_not_found' });
    expect((await caught(() => destination.list())).code).toBe('bucket_not_found');
  });

  it('[backup:s3-check] writes, checks, reads and deletes the probe object; without write permission, access_denied', async () => {
    const destination = new S3Destination(config());
    await expect(destination.check()).resolves.toEqual({ ok: true });
    expect(await destination.list()).toEqual([]);

    const readOnly = new S3Destination(config(s3.readOnly));
    await expect(readOnly.check()).resolves.toEqual({ ok: false, code: 'access_denied' });
    const file = await localFile(10);
    expect((await caught(() => readOnly.put(NAME, file.path))).code).toBe('access_denied');
    expect(await destination.list()).toEqual([]);
  });

  it('[backup:s3-network-and-deadline] closed port, silent server and invalid response give network_error, timeout and unexpected_response', async () => {
    const closed = new S3Destination(config({ endpoint: closedEndpoint }));
    await expect(closed.check()).resolves.toEqual({ ok: false, code: 'network_error' });
    expect((await caught(() => closed.list())).code).toBe('network_error');

    const mute = new S3Destination(config({ endpoint: silent.endpoint }), { requestTimeoutMs: 300, transferTimeoutMs: 300 });
    await expect(mute.check()).resolves.toEqual({ ok: false, code: 'timeout' });
    const file = await localFile(10);
    expect((await caught(() => mute.put(NAME, file.path))).code).toBe('timeout');

    const fake = new S3Destination(config({ endpoint: bogus.endpoint }), { transferTimeoutMs: 500 });
    await expect(fake.check()).resolves.toEqual({ ok: false, code: 'unexpected_response' });
    expect((await caught(() => fake.list())).code).toBe('unexpected_response');
    expect((await caught(() => fake.get('empty.phsbk', join(dir, 'empty')))).code).toBe('unexpected_response');
    expect((await caught(() => fake.get('slow.phsbk', join(dir, 'slow')))).code).toBe('timeout');
    expect((await readdir(dir)).filter((name) => name.startsWith('slow') || name.startsWith('empty'))).toEqual([]);
  });

  it('[backup:s3-error-no-secret] no captured error message contains the secret or the signature', async () => {
    const secret = `secret-${randomBytes(18).toString('base64url')}`;
    const file = await localFile(10);
    const failing = [
      new S3Destination(config({ secretAccessKey: secret })),
      new S3Destination(config({ secretAccessKey: secret, bucket: 'does-not-exist-really' })),
      new S3Destination(config({ secretAccessKey: secret, endpoint: closedEndpoint })),
      new S3Destination(config({ secretAccessKey: secret, endpoint: silent.endpoint }), { requestTimeoutMs: 200, transferTimeoutMs: 200 }),
      new S3Destination(config({ secretAccessKey: secret, endpoint: bogus.endpoint }), { transferTimeoutMs: 300 }),
    ];
    const errors: unknown[] = [];
    for (const destination of failing) {
      for (const work of [
        () => destination.list(),
        () => destination.put(NAME, file.path),
        () => destination.get('slow.phsbk', join(dir, 'output')),
        () => destination.delete(NAME),
      ]) {
        errors.push(await work().then(
          () => undefined,
          (error: unknown) => error,
        ));
      }
    }
    const thrown = errors.filter((error) => error !== undefined);
    expect(thrown.length).toBeGreaterThanOrEqual(15);
    for (const error of thrown) {
      expect(error).toBeInstanceOf(BackupError);
      const text = [inspect(error, { depth: 10 }), JSON.stringify(error), error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : ''].join('\n');
      expect(text).not.toContain(secret);
      expect(text).not.toMatch(/Signature|AWS4-HMAC-SHA256|X-Amz-|Credential=/i);
      expect(text).not.toContain('http://');
      expect(error).not.toHaveProperty('cause');
    }
  });
});

const MIB = 1024 * 1024;
const PARTS = { multipartThresholdBytes: 5 * MIB, multipartPartBytes: 5 * MIB };

async function rawRequest(method: string, key: string, query = ''): Promise<{ status: number; headers: Headers; body: string }> {
  const client = new AwsClient({ ...s3.app, service: 's3', region: s3.region, retries: 0 });
  const response = await client.fetch(`${s3.endpoint}/${s3.bucket}${key}${query}`, { method });
  return { status: response.status, headers: response.headers, body: await response.text() };
}

async function etagOf(name: string): Promise<string> {
  const head = await rawRequest('HEAD', `/${prefix}${name}`);
  expect(head.status).toBe(200);
  return head.headers.get('etag') ?? '';
}

async function pendingUploads(): Promise<number> {
  const listed = await rawRequest('GET', '', `?uploads&prefix=${encodeURIComponent(prefix)}`);
  expect(listed.status).toBe(200);
  expect(listed.body).toContain('ListMultipartUploadsResult');
  return listed.body.split('<Upload>').length - 1;
}

describe('multipart on the real S3', () => {
  it('[backup:s3-multipart-round-trip] a file above the threshold goes up in parts, comes back with the same sha256 and the ETag shows multipart', async () => {
    const destination = new S3Destination(config(), PARTS);
    const file = await localFile(11 * MIB);

    await expect(destination.put(NAME, file.path)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });

    expect(await etagOf(NAME)).toMatch(/-3"?$/);
    expect(await destination.list()).toEqual([{ name: NAME, sizeBytes: file.bytes.length }]);
    const output = join(dir, 'multipart-read');
    await expect(destination.get(NAME, output, { expectedSha256: file.sha256 })).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
    expect((await readFile(output)).equals(file.bytes)).toBe(true);
    expect(await pendingUploads()).toBe(0);
  });

  it('[backup:s3-multipart-threshold] a file at the threshold goes in a single PUT (ETag without a hyphen); one byte above goes in parts', async () => {
    const destination = new S3Destination(config(), PARTS);
    const atLimit = await localFile(5 * MIB);
    await expect(destination.put(NAME, atLimit.path)).resolves.toEqual({ sizeBytes: 5 * MIB, sha256: atLimit.sha256 });
    expect(await etagOf(NAME)).not.toContain('-');

    const above = await localFile(5 * MIB + 1);
    const other = 'physalis-daily-20261110T030001Z-a1b3.phsbk';
    await expect(destination.put(other, above.path)).resolves.toEqual({ sizeBytes: 5 * MIB + 1, sha256: above.sha256 });
    expect(await etagOf(other)).toMatch(/-2"?$/);
    const output = join(dir, 'one-byte-over');
    await expect(destination.get(other, output, { expectedSha256: above.sha256 })).resolves.toMatchObject({ sha256: above.sha256 });
  });

  it('invalid multipart options are refused at creation, naming only the field', () => {
    expect(() => new S3Destination(config(), { multipartPartBytes: MIB })).toThrow(/multipartPartBytes/);
    expect(() => new S3Destination(config(), { multipartPartBytes: 5 * MIB, multipartThresholdBytes: 4 * MIB })).toThrow(/multipartThresholdBytes/);
  });

  it('the pending uploads query sees an upload that was left open (the cleanup proof is not empty)', async () => {
    const started = await rawRequest('POST', `/${prefix}open.phsbk`, '?uploads');
    expect(started.status).toBe(200);
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(started.body)?.[1] ?? '';
    expect(uploadId).not.toBe('');
    try {
      expect(await pendingUploads()).toBe(1);
    } finally {
      await rawRequest('DELETE', `/${prefix}open.phsbk`, `?uploadId=${encodeURIComponent(uploadId)}`);
    }
    expect(await pendingUploads()).toBe(0);
  });

  it('[backup:s3-multipart-abort-on-failure] a failure in a part propagates the code and leaves no pending upload in the bucket nor an object', async () => {
    const destination = new S3Destination(config(), { ...PARTS, transferTimeoutMs: 1 });
    const file = await localFile(11 * MIB);

    expect((await caught(() => destination.put(NAME, file.path))).code).toBe('timeout');

    expect(await pendingUploads()).toBe(0);
    expect((await rawRequest('HEAD', `/${prefix}${NAME}`)).status).toBe(404);
    expect(await new S3Destination(config()).list()).toEqual([]);
  });

  it('an S3 that does not answer the start of the multipart like S3 gives unexpected_response, with nothing to abort', async () => {
    const destination = new S3Destination(config({ endpoint: bogus.endpoint }), PARTS);
    const file = await localFile(6 * MIB);

    expect((await caught(() => destination.put(NAME, file.path))).code).toBe('unexpected_response');
  });

  it.each<[MultipartFault, string]>([
    ['part_without_etag', 'unexpected_response'],
    ['complete_error_in_200', 'unexpected_response'],
    ['wrong_size_after_complete', 'checksum_mismatch'],
  ])('%s fault in the middle of the multipart: the code is %s and the upload is aborted, without masking the error', async (fault, code) => {
    const server = await startMultipartFaultServer(fault);
    try {
      const destination = new S3Destination(config({ endpoint: server.endpoint }), PARTS);
      const file = await localFile(6 * MIB);

      expect((await caught(() => destination.put(NAME, file.path))).code).toBe(code);

      const aborts = server.requests.filter((request) => request.startsWith('DELETE ') && request.includes('uploadId=test-upload'));
      expect(aborts).toHaveLength(1);
      expect(server.requests[0]).toMatch(/^POST .*\?uploads=?$/);
    } finally {
      await server.stop();
    }
  });
});
