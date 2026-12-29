import { ATTACHMENT_MAX_BYTES, ErrorResponse, FileResponse, UserId, WorkspaceId } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { openTestDb, seedSynthetic, startTestS3, TEST_USER_PASSWORD, type RunningTestS3, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../app.ts';
import { listen, type RunningServer } from '../../platform/server.ts';
import { loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let app: ReturnType<typeof createApp>;
let server: RunningServer;
let token: string;
let base: string;

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const logger = createLogger({ level: 'silent' });
  core = createCore(testDb.db, {
    storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, log: logger },
  });
  app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger,
  });
  server = await listen(app, { port: 0, host: '127.0.0.1' });
  token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  const user = await core.authenticate(token, clock.now());
  if (user === null) throw new Error('the login session should open');
  const [aurora] = (await seedSynthetic(testDb)).workspaces;
  if ((await core.resolveActor(UserId.parse(user.id), WorkspaceId.parse(aurora.id))) === null) throw new Error('the dev user should be a member of Aurora');
  base = `/workspaces/${aurora.id}`;
}, 360_000);

afterAll(async () => {
  await server.close();
  await testDb.dispose();
  await s3.stop();
});

const bearer = () => ({ Authorization: `Bearer ${token}` });

async function upload(name: string, bytes: Buffer, contentType: string): Promise<Response> {
  return app.request(`${base}/files?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...bearer(), 'Content-Length': String(bytes.length), 'Content-Type': contentType },
    body: bytes,
  });
}

async function uploaded(name: string, bytes: Buffer, contentType: string) {
  const response = await upload(name, bytes, contentType);
  expect(response.status, name).toBe(201);
  return FileResponse.parse(await response.json());
}

function decodeExtended(header: string): string {
  const match = /filename\*=UTF-8''([^;]*)$/.exec(header);
  if (match?.[1] === undefined) throw new Error(`no filename*: ${header}`);
  return decodeURIComponent(match[1]);
}

async function download(fileId: string, sent: Buffer): Promise<{ type: string; disposition: string }> {
  const response = await app.request(`${base}/files/${fileId}/content`, { headers: bearer() });
  expect(response.status).toBe(200);
  const disposition = response.headers.get('content-disposition') ?? '';
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(disposition).not.toMatch(/[\r\n]/);
  expect(disposition).toMatch(/^(inline|attachment); filename="[\x20-\x21\x23-\x24\x26-\x2e\x30-\x5b\x5d-\x7e]+"; filename\*=UTF-8''(?:[A-Za-z0-9!#$&+\-.^_`|~]|%[0-9A-F]{2})+$/);
  expect(Buffer.from(await response.arrayBuffer()).equals(sent)).toBe(true);
  return { type: response.headers.get('content-type') ?? '', disposition };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(64)]);
const HTML = Buffer.from('<!doctype html><html><body><script>window.__xss = 1</script></body></html>');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss = 1</script><rect width="1" height="1"/></svg>');
const POLYGLOT = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]), Buffer.from('<html><script>window.__xss = 1</script></html>')]);

describe('[api:hostile-attachment-end-to-end] hostile content goes up and down without becoming a page', () => {
  it('[api:hostile-attachment-end-to-end] HTML declared as image/png, SVG with script and GIF and HTML polyglot: only the real signature comes out inline', async () => {
    const cases: { name: string; bytes: Buffer; declared: string; type: string; inline: boolean }[] = [
      { name: 'photo.png', bytes: HTML, declared: 'image/png', type: 'application/octet-stream', inline: false },
      { name: 'page.html', bytes: HTML, declared: 'text/html', type: 'application/octet-stream', inline: false },
      { name: 'drawing.svg', bytes: SVG, declared: 'image/svg+xml', type: 'image/svg+xml', inline: false },
      { name: 'drawing-without-type.svg', bytes: SVG, declared: 'application/octet-stream', type: 'application/octet-stream', inline: false },
      { name: 'polyglot.html', bytes: POLYGLOT, declared: 'text/html', type: 'image/gif', inline: true },
      { name: 'image.png', bytes: PNG, declared: 'text/html', type: 'image/png', inline: true },
      { name: 'document.pdf', bytes: PDF, declared: 'application/octet-stream', type: 'application/pdf', inline: true },
    ];
    for (const sample of cases) {
      const file = await uploaded(sample.name, sample.bytes, sample.declared);
      expect(file.mimeType, sample.name).toBe(sample.type);
      const served = await download(file.id, sample.bytes);
      expect(served.type, sample.name).toBe(sample.type);
      expect(served.disposition.startsWith(sample.inline ? 'inline;' : 'attachment;'), sample.name).toBe(true);
    }
  });

  it('[api:hostile-attachment-end-to-end] names with quotes, ../, %0d%0a and emoji come down in a safe Content-Disposition; a real CRLF in the name is refused', async () => {
    const names = ['a"b".txt', '../../etc/passwd', 'note%0d%0aSet-Cookie: x=1.txt', 'report 📎 final.pdf', '"; filename="fake.html', '..\\..\\boot.ini'];
    for (const name of names) {
      const bytes = name.endsWith('.pdf') ? PDF : Buffer.from(`content of ${name}`);
      const file = await uploaded(name, bytes, 'text/plain');
      expect(file.name).toBe(name);
      const { disposition } = await download(file.id, bytes);
      expect(decodeExtended(disposition), name).toBe(name);
      expect(disposition.split('"').length, name).toBe(3);
    }
    for (const name of ['note\r\nSet-Cookie: x=1.txt', 'note\nsecond line.txt', 'note\u0000.txt']) {
      const response = await upload(name, Buffer.from('content'), 'text/plain');
      expect(response.status, JSON.stringify(name)).toBe(422);
      expect(ErrorResponse.parse(await response.json()).error.code).toBe('validation');
    }
  });

  it('[api:hostile-attachment-end-to-end] without Content-Length, chunked and above 25 MiB, the upload is refused by the API entry point and nothing is stored', async () => {
    const CountRow = z.object({ count: z.coerce.number() });
    const files = async () => CountRow.parse((await testDb.pool.query("select count(*) as count from files where state <> 'deleted'")).rows[0]).count;
    const before = await files();

    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: '127.0.0.1',
          port: server.port,
          path: `${base}/files?name=large.bin`,
          method: 'POST',
          headers: { ...bearer(), 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked' },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('end', () => {
            resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
          });
        },
      );
      outgoing.on('error', (error) => {
        if (!outgoing.writableEnded) reject(error);
      });
      const chunk = randomBytes(1024 * 1024);
      const send = (left: number) => {
        if (left <= 0 || outgoing.destroyed) {
          outgoing.end();
          return;
        }
        if (outgoing.write(chunk)) setImmediate(send, left - chunk.length);
        else
          outgoing.once('drain', () => {
            send(left - chunk.length);
          });
      };
      send(ATTACHMENT_MAX_BYTES + 2 * chunk.length);
    });

    expect(result.status).toBe(422);
    const error = ErrorResponse.parse(JSON.parse(result.body)).error;
    expect(error.code).toBe('validation');
    expect(JSON.stringify(error.details)).toContain('content-length');
    expect(await files()).toBe(before);
  }, 120_000);
});
