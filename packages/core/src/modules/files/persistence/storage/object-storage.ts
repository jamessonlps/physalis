import { AwsClient } from 'aws4fetch';
import { createLogger } from '@physalis/telemetry';
import { StorageFailure } from '../../../../shared/domain/index.ts';
import { errorTypeOf } from '../../../../shared/persistence/index.ts';
import type { StorageConfig, StorageLog } from '../../domain/storage-config.ts';

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [200, 600, 1800];
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 5 * 60_000;

export interface StoredObject {
  readonly body: ReadableStream<Uint8Array>;
  readonly sizeBytes: number;
}

export interface ObjectStorage {
  put(key: string, body: ReadableStream<Uint8Array>, contentLength: number): Promise<void>;
  head(key: string): Promise<number | null>;
  get(key: string): Promise<StoredObject>;
  remove(key: string): Promise<void>;
}

type Operation = 'put' | 'head' | 'get' | 'delete';

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function logFailure(log: StorageLog, operation: Operation, status: number | null, error: unknown): void {
  log.warn(
    { s3_operation: operation, http_status: status, error_type: errorTypeOf(error) },
    'file storage failed',
  );
}

export function createObjectStorage(config: StorageConfig): ObjectStorage {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: config.region,
    retries: 0,
  });
  const base = `${config.endpoint.replace(/\/+$/, '')}/${config.bucket}`;
  const delays = config.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const requestTimeoutMs = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const uploadTimeoutMs = config.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const log = config.log ?? createLogger();
  const urlOf = (key: string): string => `${base}/${key}`;

  async function send(url: string, init: Parameters<AwsClient['sign']>[1], timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    try {
      return await fetch(await client.sign(url, init), { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function repeatable(operation: Operation, method: 'HEAD' | 'GET' | 'DELETE', key: string, accepted: readonly number[]): Promise<Response> {
    for (let attempt = 0; ; attempt += 1) {
      let failure: unknown;
      let status: number | null = null;
      try {
        const response = await send(urlOf(key), { method }, requestTimeoutMs);
        if (response.ok || accepted.includes(response.status)) return response;
        status = response.status;
        await response.body?.cancel();
        failure = new Error('S3 response rejected');
      } catch (error) {
        failure = error;
      }
      const delay = status !== null && status < 500 ? undefined : delays[attempt];
      if (delay === undefined) {
        logFailure(log, operation, status, failure);
        throw new StorageFailure('unavailable');
      }
      await pause(delay);
    }
  }

  return {
    async put(key, body, contentLength) {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, uploadTimeoutMs);
      try {
        const request = await client.sign(urlOf(key), { method: 'PUT', headers: { 'content-length': String(contentLength) }, body });
        const response = await fetch(request, { signal: controller.signal });
        await response.body?.cancel();
        if (!response.ok) {
          logFailure(log, 'put', response.status, new Error('S3 response rejected'));
          throw new StorageFailure('unavailable');
        }
      } catch (error) {
        if (error instanceof StorageFailure) throw error;
        logFailure(log, 'put', null, error);
        throw new StorageFailure('unavailable');
      } finally {
        clearTimeout(timer);
      }
    },

    async head(key) {
      const response = await repeatable('head', 'HEAD', key, [404]);
      if (response.status === 404) return null;
      return sizeOf(log, 'head', response);
    },

    async get(key) {
      const response = await repeatable('get', 'GET', key, []);
      if (response.body === null) {
        logFailure(log, 'get', response.status, new Error('response without a body'));
        throw new StorageFailure('unavailable');
      }
      return { body: response.body, sizeBytes: sizeOf(log, 'get', response) };
    },

    async remove(key) {
      const response = await repeatable('delete', 'DELETE', key, [404]);
      await response.body?.cancel();
    },
  };
}

function sizeOf(log: StorageLog, operation: Operation, response: Response): number {
  const size = Number.parseInt(String(response.headers.get('content-length')), 10);
  if (!Number.isSafeInteger(size) || size < 0) {
    logFailure(log, operation, response.status, new Error('response without a length'));
    throw new StorageFailure('unavailable');
  }
  return size;
}
