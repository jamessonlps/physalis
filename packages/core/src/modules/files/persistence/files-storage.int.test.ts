import { ATTACHMENT_MAX_BYTES } from '@physalis/contracts';
import { files } from '@physalis/db';
import {
  closedPortEndpoint,
  createCoreFixture,
  openTestDb,
  startSilentServer,
  startTestS3,
  waitFor,
  type CoreFixture,
  type RunningFaultServer,
  type RunningTestS3,
  type TestDb,
} from '@physalis/testing';
import { AwsClient } from 'aws4fetch';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { StorageConfig } from '../domain/storage-config.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCore, openCore } from '../../../create-core.ts';
import { createObjectStorage } from './storage/object-storage.ts';

type Method = 'PUT' | 'HEAD' | 'GET' | 'DELETE';

interface FakeS3 {
  readonly endpoint: string;
  readonly calls: { method: Method; path: string }[];
  received(): number;
  failNext(method: Method, status: number, times: number): void;
  failAlways(method: Method, status: number): void;
  lieAboutSize(size: number): void;
  chunkedGet(): void;
  emptyGet(): void;
  headWithoutLength(): void;
  stop(): Promise<void>;
}

async function startFakeS3(): Promise<FakeS3> {
  const stored = new Map<string, Buffer>();
  const scripted = new Map<Method, { status: number; times: number }>();
  const always = new Map<Method, number>();
  const calls: FakeS3['calls'] = [];
  let receivedBytes = 0;
  let declaredSize: number | undefined;
  let chunked = false;
  let empty = false;
  let noHeadLength = false;
  const sockets = new Set<import('node:net').Socket>();

  const handle = (request: IncomingMessage, response: ServerResponse) => {
    const method = z.enum(['PUT', 'HEAD', 'GET', 'DELETE']).parse(request.method);
    const path = request.url ?? '';
    calls.push({ method, path });
    const parts: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      if (method === 'PUT') receivedBytes += chunk.length;
      parts.push(chunk);
    });
    request.on('end', () => {
      const next = scripted.get(method);
      const status = next !== undefined && next.times > 0 ? next.status : always.get(method);
      if (next !== undefined && next.times > 0) next.times -= 1;
      if (status !== undefined) {
        response.writeHead(status).end();
        return;
      }
      if (method === 'PUT') {
        stored.set(path, Buffer.concat(parts));
        response.writeHead(200).end();
      } else if (method === 'DELETE') {
        stored.delete(path);
        response.writeHead(204).end();
      } else if (method === 'HEAD') {
        const object = stored.get(path);
        if (object === undefined) response.writeHead(404).end();
        else if (noHeadLength) response.writeHead(200).end();
        else response.writeHead(200, { 'content-length': String(declaredSize ?? object.length) }).end();
      } else if (empty) {
        response.writeHead(204).end();
      } else if (chunked) {
        response.writeHead(200);
        response.write('chunk');
        response.end();
      } else {
        const object = stored.get(path);
        if (object === undefined) response.writeHead(404).end();
        else response.writeHead(200, { 'content-length': String(object.length) }).end(object);
      }
    });
  };

  const server: Server = createServer(handle);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the server did not open a TCP port');
  return {
    endpoint: `http://127.0.0.1:${String(address.port)}`,
    calls,
    received: () => receivedBytes,
    failNext: (method, status, times) => void scripted.set(method, { status, times }),
    failAlways: (method, status) => void always.set(method, status),
    lieAboutSize: (size) => {
      declaredSize = size;
    },
    chunkedGet: () => {
      chunked = true;
    },
    emptyGet: () => {
      empty = true;
    },
    headWithoutLength: () => {
      noHeadLength = true;
    },
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

const CREDENTIALS = { accessKeyId: 'AKTEST0123456789', secretAccessKey: 'test-random-secret-0123456789', region: 'us-east-1', bucket: 'physalis-test' };
const FAST: Pick<StorageConfig, 'retryDelaysMs' | 'requestTimeoutMs'> = { retryDelaysMs: [5, 5], requestTimeoutMs: 1000 };

function configFor(endpoint: string, extra: Partial<StorageConfig> = {}): StorageConfig {
  return { endpoint, ...CREDENTIALS, ...FAST, ...extra };
}

let testDb: TestDb;
let s3: RunningTestS3;
let s3Client: AwsClient;
let realCore: ApiCore;
let fx: CoreFixture;
const servers: { stop(): Promise<void> }[] = [];

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  s3Client = new AwsClient({ ...s3.app, service: 's3', region: s3.region, retries: 0 });
  realCore = createCore(testDb.db, {
    storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region },
  });
}, 360_000);

afterAll(async () => {
  for (const server of servers) await server.stop();
  await testDb.dispose();
  await s3.stop();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Storage workspace');
});

async function fake(): Promise<FakeS3> {
  const server = await startFakeS3();
  servers.push(server);
  return server;
}

function coreOn(config: StorageConfig): ApiCore {
  return createCore(testDb.db, { storage: config });
}

function streamOf(bytes: Buffer, chunkSize = 64 * 1024): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

const fileRows = () => testDb.db.select().from(files).where(eq(files.workspaceId, fx.workspaceId));

async function objectStatus(storageKey: string): Promise<number> {
  const response = await s3Client.fetch(`${s3.endpoint}/${s3.bucket}/${storageKey}`, { method: 'HEAD' });
  await response.arrayBuffer();
  return response.status;
}

describe('[core:attachment-streaming-upload] the body is not joined before the upload', () => {
  it('[core:attachment-streaming-upload] a lazy source of 20 MB only delivers the last chunk after the server has already received bytes', async () => {
    const server = await fake();
    const core = coreOn(configFor(server.endpoint));
    const chunk = Buffer.alloc(1024 * 1024, 3);
    const total = 20;
    let produced = 0;
    let lastChunkAfterReceiving = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (produced === total) {
          controller.close();
          return;
        }
        if (produced === total - 1) {
          await waitFor(() => server.received() > 0, { timeoutMs: 15_000, description: 'the server to receive bytes before the last passage' });
          lastChunkAfterReceiving = server.received() > 0;
        }
        produced += 1;
        controller.enqueue(chunk);
      },
    });

    const file = await core.uploadFile(fx.ctx, { name: 'large.bin', contentType: null, contentLength: total * chunk.length, body });

    expect(lastChunkAfterReceiving).toBe(true);
    expect(file.sizeBytes).toBe(total * chunk.length);
    expect(server.received()).toBe(total * chunk.length);
    expect(server.calls.map((call) => call.method)).toEqual(['PUT', 'HEAD']);
    expect((await fileRows())[0]?.state).toBe('available');
  }, 60_000);
});

describe('[core:attachment-stream-limit] the cut during the upload', () => {
  it('[core:attachment-stream-limit] a body that passes the 25 MiB limit in the middle of the stream gives too_large, with no object in S3 and no available row', async () => {
    const bytes = randomBytes(ATTACHMENT_MAX_BYTES + 1);

    const error = await rejectionOf(realCore.uploadFile(fx.ctx, { name: 'over.bin', contentType: null, contentLength: ATTACHMENT_MAX_BYTES, body: streamOf(bytes, 1024 * 1024) }));

    expect(error).toMatchObject({ name: 'StorageFailure', kind: 'too_large' });
    const [row] = await fileRows();
    expect(row?.state).toBe('deleted');
    expect(await objectStatus(row?.storageKey ?? '')).toBe(404);
  }, 120_000);

  it('[core:attachment-stream-limit] a body bigger than declared gives too_large and a smaller one gives length_mismatch, with no object and no available row', async () => {
    const longer = await rejectionOf(realCore.uploadFile(fx.ctx, { name: 'larger.bin', contentType: null, contentLength: 1000, body: streamOf(randomBytes(2000)) }));
    const shorter = await rejectionOf(realCore.uploadFile(fx.ctx, { name: 'smaller.bin', contentType: null, contentLength: 1000, body: streamOf(randomBytes(500)) }));

    expect(longer).toMatchObject({ kind: 'too_large' });
    expect(shorter).toMatchObject({ kind: 'length_mismatch' });
    const rows = await fileRows();
    expect(rows.map((row) => row.state)).toEqual(['deleted', 'deleted']);
    for (const row of rows) expect(await objectStatus(row.storageKey)).toBe(404);
  });

  it('[core:attachment-stream-limit] the client that gives up in the middle of the upload leaves the file deleted and the object out of S3', async () => {
    let step = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        step += 1;
        if (step === 1) controller.enqueue(randomBytes(70_000));
        else controller.error(new Error('the client gave up'));
      },
    });

    const error = await rejectionOf(realCore.uploadFile(fx.ctx, { name: 'gave-up.bin', contentType: null, contentLength: 200_000, body }));

    expect(error).toMatchObject({ name: 'StorageFailure', kind: 'unavailable' });
    const [row] = await fileRows();
    expect(row?.state).toBe('deleted');
    expect(await objectStatus(row?.storageKey ?? '')).toBe(404);
  });
});

describe('[core:attachment-s3-failure] the storage is down', () => {
  const expectCleanFailure = async (error: unknown) => {
    expect(error).toMatchObject({ name: 'StorageFailure', kind: 'unavailable', message: 'file storage: unavailable' });
    expect(JSON.stringify(error)).not.toContain(CREDENTIALS.secretAccessKey);
    const rows = await fileRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('deleted');
    expect(rows[0]?.sizeBytes).toBeNull();
  };

  it('[core:attachment-s3-failure] S3 answering 500 on the PUT: sanitized unavailable error, nothing available, and the PUT is not repeated', async () => {
    const server = await fake();
    server.failAlways('PUT', 500);
    server.failAlways('DELETE', 500);
    const core = coreOn(configFor(server.endpoint));

    await expectCleanFailure(await rejectionOf(core.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 10, body: streamOf(randomBytes(10)) })));

    expect(server.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    expect(server.calls.filter((call) => call.method === 'DELETE')).toHaveLength(3);
  });

  it('[core:attachment-s3-failure] closed port: sanitized unavailable error and nothing available', async () => {
    const core = coreOn(configFor(await closedPortEndpoint()));

    await expectCleanFailure(await rejectionOf(core.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 10, body: streamOf(randomBytes(10)) })));
  });

  it('[core:attachment-s3-failure] S3 that accepts the connection and does not answer: the upload deadline expires as unavailable', async () => {
    const silent: RunningFaultServer = await startSilentServer();
    servers.push(silent);
    const core = coreOn(configFor(silent.endpoint, { uploadTimeoutMs: 300, requestTimeoutMs: 300 }));

    await expectCleanFailure(await rejectionOf(core.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 10, body: streamOf(randomBytes(10)) })));
  });

  it('[core:attachment-s3-failure] an object that arrives with a size different from the counted one is refused and never becomes available', async () => {
    const server = await fake();
    server.lieAboutSize(999);
    const core = coreOn(configFor(server.endpoint));

    await expectCleanFailure(await rejectionOf(core.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 10, body: streamOf(randomBytes(10)) })));
  });

  it('[core:attachment-s3-failure] storage off: upload and download give unavailable without creating a row', async () => {
    const off = createCore(testDb.db);

    expect(await rejectionOf(off.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 3, body: streamOf(Buffer.from('abc')) }))).toMatchObject({ kind: 'unavailable' });
    expect(await fileRows()).toHaveLength(0);
    const file = await realCore.uploadFile(fx.ctx, { name: 'a.bin', contentType: null, contentLength: 3, body: streamOf(Buffer.from('abc')) });
    expect(await rejectionOf(off.openFile(fx.ctx, file.id))).toMatchObject({ kind: 'unavailable' });
  });
});

describe('[core:attachment-storage-env] the storage reaches the core through openCore', () => {
  it('[core:attachment-storage-env] openCore takes the storage as the third parameter (the second is still the pool one); without it the storage stays off', async () => {
    const withStorage = openCore(testDb.connectionString, { max: 2 }, { storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region } });
    const without = openCore(testDb.connectionString, { max: 2 });
    try {
      const file = await withStorage.core.uploadFile(fx.ctx, { name: 'through-open-core.bin', contentType: null, contentLength: 3, body: streamOf(Buffer.from('abc')) });
      expect(file.sizeBytes).toBe(3);
      expect(await rejectionOf(without.core.uploadFile(fx.ctx, { name: 'without.bin', contentType: null, contentLength: 3, body: streamOf(Buffer.from('abc')) }))).toMatchObject({ kind: 'unavailable' });
    } finally {
      await withStorage.close();
      await without.close();
    }
  });
});

describe('[core:attachment-tolerates-startup] the S3 that is still starting', () => {
  it('[core:attachment-tolerates-startup] HEAD, GET and DELETE retry with a wait and pass after two 503s', async () => {
    const server = await fake();
    const storage = createObjectStorage(configFor(server.endpoint));
    await storage.put('ws/a', streamOf(Buffer.from('content')), 7);
    server.calls.length = 0;

    server.failNext('HEAD', 503, 2);
    expect(await storage.head('ws/a')).toBe(7);
    server.failNext('GET', 503, 2);
    const object = await storage.get('ws/a');
    expect(object.sizeBytes).toBe(7);
    expect(Buffer.from(await new Response(object.body).arrayBuffer()).toString()).toBe('content');
    server.failNext('DELETE', 503, 2);
    await storage.remove('ws/a');

    expect(server.calls.map((call) => call.method)).toEqual(['HEAD', 'HEAD', 'HEAD', 'GET', 'GET', 'GET', 'DELETE', 'DELETE', 'DELETE']);
  });

  it('[core:attachment-tolerates-startup] the PUT is not repeated: a 503 is a single failure', async () => {
    const server = await fake();
    const storage = createObjectStorage(configFor(server.endpoint));
    server.failNext('PUT', 503, 1);

    expect(await rejectionOf(storage.put('ws/b', streamOf(Buffer.from('x')), 1))).toMatchObject({ kind: 'unavailable' });

    expect(server.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('[core:attachment-tolerates-startup] a 5xx that does not clear exhausts the attempts, 4xx is not repeated, 404 on HEAD is null and on DELETE is success', async () => {
    const server = await fake();
    const storage = createObjectStorage(configFor(server.endpoint));

    server.failAlways('HEAD', 503);
    expect(await rejectionOf(storage.head('ws/c'))).toMatchObject({ kind: 'unavailable' });
    expect(server.calls.filter((call) => call.method === 'HEAD')).toHaveLength(3);

    server.calls.length = 0;
    server.failAlways('GET', 403);
    expect(await rejectionOf(storage.get('ws/c'))).toMatchObject({ kind: 'unavailable' });
    expect(server.calls).toHaveLength(1);

    const clean = await fake();
    const other = createObjectStorage(configFor(clean.endpoint));
    expect(await other.head('ws/nonexistent')).toBeNull();
    await other.remove('ws/nonexistent');
  });

  it('[core:attachment-tolerates-startup] a closed port retries and ends in unavailable; a response without size or without body too', async () => {
    const closed = createObjectStorage(configFor(await closedPortEndpoint()));
    expect(await rejectionOf(closed.head('ws/d'))).toMatchObject({ kind: 'unavailable' });
    expect(await rejectionOf(closed.remove('ws/d'))).toMatchObject({ kind: 'unavailable' });

    const server = await fake();
    const storage = createObjectStorage(configFor(server.endpoint));
    await storage.put('ws/e', streamOf(Buffer.from('abc')), 3);
    server.headWithoutLength();
    expect(await rejectionOf(storage.head('ws/e'))).toMatchObject({ kind: 'unavailable' });
    server.chunkedGet();
    expect(await rejectionOf(storage.get('ws/e'))).toMatchObject({ kind: 'unavailable' });
    server.emptyGet();
    expect(await rejectionOf(storage.get('ws/e'))).toMatchObject({ kind: 'unavailable' });
  });

  it('[core:attachment-tolerates-startup] a wrong credential is a real S3 403: unavailable, without retrying and without leaking the credential', async () => {
    const wrong = createObjectStorage({ endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: 'wrong-secret-0123456789', region: s3.region, ...FAST });

    const error = await rejectionOf(wrong.head('ws/any'));

    expect(error).toMatchObject({ kind: 'unavailable' });
    expect(String(error)).not.toContain('wrong-secret');
  });
});
