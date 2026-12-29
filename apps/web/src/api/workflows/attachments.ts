import { attachmentProblem } from '@physalis/ui';
import { FileResponse } from '@physalis/contracts';

import { apiErrorFromResponse, invalidResponseError, networkError } from '../core/errors';
import { workspacePath } from '../core/paths';
import { DEFAULT_BASE_URL } from '../mappers/attachments';

export class UploadRefusedError extends Error {
  override readonly name = 'UploadRefusedError';
  readonly reason: 'empty' | 'too-large';

  constructor(reason: 'empty' | 'too-large', message: string) {
    super(message);
    this.reason = reason;
  }
}

export class UploadCancelledError extends Error {
  override readonly name = 'UploadCancelledError';

  constructor() {
    super('The upload was canceled.');
  }
}

export interface UploadProgress {
  readonly lengthComputable: boolean;
  readonly loaded: number;
  readonly total: number;
}

export interface UploadRequest {
  readonly upload: { addEventListener(type: 'progress', listener: (event: UploadProgress) => void): void };
  withCredentials: boolean;
  readonly status: number;
  readonly responseText: string;
  addEventListener(type: 'load' | 'error' | 'abort' | 'timeout', listener: () => void): void;
  open(method: string, url: string): void;
  setRequestHeader(name: string, value: string): void;
  getResponseHeader(name: string): string | null;
  send(body: Blob): void;
  abort(): void;
}

export interface UploadConfig {
  baseUrl?: string;
  now?: () => Date;
  traceparent?: () => string | null;
}

export interface UploadHooks {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  createRequest?: () => UploadRequest;
}

function refusalOf(file: { name: string; size: number }): UploadRefusedError | null {
  const problem = attachmentProblem(file);
  if (problem === null) return null;
  return new UploadRefusedError(file.size === 0 ? 'empty' : 'too-large', problem);
}

export function uploadFile(config: UploadConfig, workspaceId: string, file: File, hooks: UploadHooks = {}): Promise<FileResponse> {
  const refusal = refusalOf(file);
  if (refusal !== null) return Promise.reject(refusal);
  if (hooks.signal?.aborted === true) return Promise.reject(new UploadCancelledError());
  const request: UploadRequest = (hooks.createRequest ?? (() => new XMLHttpRequest()))();
  const url = `${config.baseUrl ?? DEFAULT_BASE_URL}${workspacePath(workspaceId, 'files')}?name=${encodeURIComponent(file.name)}`;
  const now = config.now ?? (() => new Date());

  return new Promise<FileResponse>((resolve, reject) => {
    const onAbort = () => {
      request.abort();
    };
    const finish = () => {
      hooks.signal?.removeEventListener('abort', onAbort);
    };
    const responseOf = (): Response => {
      const headers = new Headers();
      for (const name of ['X-Trace-Id', 'Retry-After', 'Content-Type']) {
        const value = request.getResponseHeader(name);
        if (value !== null) headers.set(name, value);
      }
      return new Response(request.responseText, { status: request.status, headers });
    };

    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable && event.total > 0) hooks.onProgress?.(Math.min(99, Math.floor((event.loaded / event.total) * 100)));
    });
    request.addEventListener('load', () => {
      finish();
      const response = responseOf();
      if (request.status < 200 || request.status >= 300) {
        void apiErrorFromResponse(response, now()).then(reject);
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(request.responseText);
      } catch (error) {
        reject(invalidResponseError(response, error));
        return;
      }
      const parsed = FileResponse.safeParse(payload);
      if (!parsed.success) {
        reject(invalidResponseError(response));
        return;
      }
      hooks.onProgress?.(100);
      resolve(parsed.data);
    });
    const failed = () => {
      finish();
      reject(networkError(undefined));
    };
    request.addEventListener('error', failed);
    request.addEventListener('timeout', failed);
    request.addEventListener('abort', () => {
      finish();
      reject(new UploadCancelledError());
    });
    hooks.signal?.addEventListener('abort', onAbort, { once: true });

    request.open('POST', url);
    request.withCredentials = true;
    request.setRequestHeader('Accept', 'application/json');
    const traceparent = config.traceparent?.() ?? null;
    if (traceparent !== null) request.setRequestHeader('traceparent', traceparent);
    request.send(file);
  });
}
