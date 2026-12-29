import { it, expect, vi, describe, afterEach } from 'vitest';
import { FileResponse, ATTACHMENT_MAX_BYTES } from '@physalis/contracts';

import { ApiError } from '../core/errors';
import { UploadCancelledError, uploadFile, UploadRefusedError, type UploadRequest, type UploadProgress } from './attachments';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const FILE = '00000000-0000-4000-8000-000000000701';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

const API_FILE = {
  id: FILE,
  ref: 'FILE-1',
  name: 'contract.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 5,
  sha256: 'a'.repeat(64),
  createdAt: '2026-11-18T15:00:00.000Z',
};

class FakeRequest implements UploadRequest {
  readonly listeners = new Map<string, (() => void)[]>();
  readonly progressListeners: ((event: UploadProgress) => void)[] = [];
  readonly headers = new Map<string, string>();
  readonly responseHeaders = new Map<string, string>();
  readonly upload = {
    addEventListener: (_type: 'progress', listener: (event: UploadProgress) => void) => {
      this.progressListeners.push(listener);
    },
  };
  withCredentials = false;
  status = 0;
  responseText = '';
  opened: { method: string; url: string } | null = null;
  sent: Blob | null = null;
  aborted = false;

  addEventListener(type: 'load' | 'error' | 'abort' | 'timeout', listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  open(method: string, url: string): void {
    this.opened = { method, url };
  }
  setRequestHeader(name: string, value: string): void {
    this.headers.set(name, value);
  }
  getResponseHeader(name: string): string | null {
    return this.responseHeaders.get(name) ?? null;
  }
  send(body: Blob): void {
    this.sent = body;
  }
  abort(): void {
    this.aborted = true;
    this.emit('abort');
  }
  emit(type: 'load' | 'error' | 'abort' | 'timeout'): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
  progress(event: UploadProgress): void {
    for (const listener of this.progressListeners) listener(event);
  }
  respond(status: number, body: unknown, headers: Record<string, string> = {}): void {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    for (const [name, value] of Object.entries(headers)) this.responseHeaders.set(name, value);
    this.emit('load');
  }
}

const file = (name = 'contract.pdf', content = 'abcde', type = 'application/pdf') => new File([content], name, { type });

function start(target: File = file(), hooks: Parameters<typeof uploadFile>[3] = {}, config: Parameters<typeof uploadFile>[0] = {}) {
  const request = new FakeRequest();
  const result = uploadFile(config, WS, target, { ...hooks, createRequest: () => request });
  return { request, result };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('[web-api:attachment-upload] the file upload', () => {
  it('[web-api:attachment-upload] opens the POST with the name in the query, the same-origin cookie and the file as the body, without Idempotency-Key, and returns the checked file', async () => {
    const { request, result } = start(file('final report.pdf'), {}, { traceparent: () => '00-aaaa-bbbb-01' });

    expect(request.opened).toEqual({ method: 'POST', url: `/api/workspaces/${WS}/files?name=final%20report.pdf` });
    expect(request.withCredentials).toBe(true);
    expect(request.headers.get('Idempotency-Key')).toBeUndefined();
    expect(request.headers.get('Accept')).toBe('application/json');
    expect(request.headers.get('traceparent')).toBe('00-aaaa-bbbb-01');
    expect(request.sent?.size).toBe(5);

    request.respond(201, API_FILE);

    expect(await result).toEqual(FileResponse.parse(API_FILE));
  });

  it('[web-api:attachment-upload] the progress is real (loaded over total), never goes past 99 before the response and reaches 100 only after it; without a computable size it does not announce', async () => {
    const percents: number[] = [];
    const { request, result } = start(file(), { onProgress: (percent) => percents.push(percent) });

    request.progress({ lengthComputable: true, loaded: 1, total: 4 });
    request.progress({ lengthComputable: true, loaded: 4, total: 4 });
    request.progress({ lengthComputable: false, loaded: 2, total: 0 });
    request.progress({ lengthComputable: true, loaded: 0, total: 0 });
    expect(percents).toEqual([25, 99]);
    request.respond(201, API_FILE);
    await result;

    expect(percents).toEqual([25, 99, 100]);
  });

  it('[web-api:attachment-upload] works without a progress listener, without traceparent and without a signal', async () => {
    const { request, result } = start();
    request.progress({ lengthComputable: true, loaded: 1, total: 2 });

    request.respond(201, API_FILE);

    expect((await result).id).toBe(FILE);
    expect(request.headers.has('traceparent')).toBe(false);
  });

  it('[web-api:attachment-upload] a 413 for the file, a 503 for the storage and a 422 become ApiError with the code, the body’s traceId and the header’s when there is no body', async () => {
    const cases: [number, Record<string, unknown> | string, string | null, 'rejected' | 'unavailable' | 'validation'][] = [
      [413, { error: { code: 'payload_too_large', message: 'x', traceId: TRACE } }, 'payload_too_large', 'rejected'],
      [503, { error: { code: 'storage_unavailable', message: 'x', traceId: TRACE } }, 'storage_unavailable', 'unavailable'],
      [422, { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['body'], code: 'length_mismatch' }] } } }, 'validation', 'validation'],
      [503, '<html>proxy down</html>', null, 'unavailable'],
    ];
    for (const [status, body, code, kind] of cases) {
      const { request, result } = start();
      request.respond(status, body, { 'X-Trace-Id': TRACE });

      const error = await rejectionOf(result);

      expect(error, String(status)).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ kind, status, code, traceId: TRACE });
    }
    const { request, result } = start();
    request.respond(422, { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['body'], code: 'empty' }] } } });
    expect(await rejectionOf(result)).toMatchObject({ issues: [{ path: ['body'], code: 'empty' }] });
  });

  it('[web-api:attachment-upload] a 429’s Retry-After arrives in seconds', async () => {
    const { request, result } = start(file(), {}, { now: () => new Date('2026-11-18T12:00:00Z') });

    request.respond(429, { error: { code: 'rate_limited', message: 'x', traceId: TRACE } }, { 'Retry-After': '30' });

    expect(await rejectionOf(result)).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 30 });
  });

  it('[web-api:attachment-upload] network down and deadline exceeded become unavailable without status, and a 2xx response outside the contract or without JSON is invalid-response', async () => {
    const failed = start();
    failed.request.emit('error');
    const slow = start();
    slow.request.emit('timeout');
    const wrongShape = start();
    wrongShape.request.respond(201, { id: 'x' });
    const notJson = start();
    notJson.request.respond(201, 'not JSON');

    expect(await rejectionOf(failed.result)).toMatchObject({ kind: 'unavailable', status: null, code: null });
    expect(await rejectionOf(slow.result)).toMatchObject({ kind: 'unavailable', status: null });
    expect(await rejectionOf(wrongShape.result)).toMatchObject({ kind: 'invalid-response', status: 201 });
    expect(await rejectionOf(notJson.result)).toMatchObject({ kind: 'invalid-response', status: 201 });
  });

  it('[web-api:attachment-upload] the aborted signal cancels the upload and rejects with UploadCancelledError; already aborted does not even open the request; after the end, the signal does nothing anymore', async () => {
    const controller = new AbortController();
    const { request, result } = start(file(), { signal: controller.signal });

    controller.abort();

    expect(await rejectionOf(result)).toBeInstanceOf(UploadCancelledError);
    expect(request.aborted).toBe(true);

    const already = new AbortController();
    already.abort();
    const never = new FakeRequest();
    expect(await rejectionOf(uploadFile({}, WS, file(), { signal: already.signal, createRequest: () => never }))).toBeInstanceOf(UploadCancelledError);
    expect(never.opened).toBeNull();

    const finished = new AbortController();
    const done = start(file(), { signal: finished.signal });
    done.request.respond(201, API_FILE);
    await done.result;
    finished.abort();
    expect(done.request.aborted).toBe(false);
  });

  it('[web-api:attachment-upload] an empty file or one above 25 MB is refused before uploading, with the screen sentences, and the exact limit goes up', async () => {
    const created: FakeRequest[] = [];
    const attempt = (target: File) => uploadFile({}, WS, target, { createRequest: () => created[created.push(new FakeRequest()) - 1] ?? new FakeRequest() });
    const empty = await rejectionOf(attempt(file('empty.txt', '')));
    const huge = file('huge.bin', 'x');
    Object.defineProperty(huge, 'size', { value: ATTACHMENT_MAX_BYTES + 1 });
    const tooLarge = await rejectionOf(attempt(huge));

    expect(empty).toBeInstanceOf(UploadRefusedError);
    expect(empty).toMatchObject({ reason: 'empty', message: 'empty.txt is empty.' });
    expect(tooLarge).toMatchObject({ reason: 'too-large', message: 'huge.bin is larger than 25 MB.' });
    expect(created).toHaveLength(0);

    const exact = file('exact.bin', 'x');
    Object.defineProperty(exact, 'size', { value: ATTACHMENT_MAX_BYTES });
    const sending = attempt(exact);
    expect(created).toHaveLength(1);
    created[0]?.respond(201, API_FILE);
    expect((await sending).id).toBe(FILE);
  });

  it('[web-api:attachment-upload] without createRequest it uses the browser’s XMLHttpRequest, and never retries on its own', async () => {
    const instances: FakeRequest[] = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class extends FakeRequest {
        constructor() {
          super();
          instances.push(this);
        }
      },
    );

    const result = uploadFile({ baseUrl: '/another' }, WS, file());
    instances[0]?.emit('error');

    expect(await rejectionOf(result)).toMatchObject({ kind: 'unavailable' });
    expect(instances).toHaveLength(1);
    expect(instances[0]?.opened?.url).toBe(`/another/workspaces/${WS}/files?name=contract.pdf`);
  });
});
