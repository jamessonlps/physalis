import { apiErrorFromResponse, invalidResponseError, isApiError, isRetryable, networkError, type ApiError } from './errors';
import { createIdempotencyKey } from './idempotency';

export interface ResponseSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export const NO_CONTENT: ResponseSchema<undefined> = {
  safeParse: (input) => (input === undefined ? { success: true, data: undefined } : { success: false }),
};

export type QueryValue = string | number | boolean | readonly string[] | null | undefined;

export interface ReadRequest<T> {
  path: string;
  query?: Record<string, QueryValue>;
  schema: ResponseSchema<T>;
  signal?: AbortSignal;
}

export interface WriteRequest<T> {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  schema: ResponseSchema<T>;
  idempotencyKey?: string;
  maxAttempts?: number;
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  createKey?: () => string;
  wait?: (ms: number) => Promise<void>;
  now?: () => Date;
  traceparent?: () => string | null;
  maxWriteAttempts?: number;
  onError?: (error: ApiError, request: { method: string }) => void;
}

export interface ApiClient {
  read<T>(request: ReadRequest<T>): Promise<T>;
  write<T>(request: WriteRequest<T>): Promise<T>;
}

export function backoffMs(attempt: number): number {
  return 300 * 3 ** (attempt - 2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function queryString(query: Record<string, QueryValue> | undefined): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'object') for (const item of value) params.append(name, item);
    else params.append(name, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? '/api';
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const createKey = options.createKey ?? createIdempotencyKey;
  const wait = options.wait ?? sleep;
  const now = options.now ?? (() => new Date());
  const maxWriteAttempts = options.maxWriteAttempts ?? 3;

  async function send<T>(
    method: string,
    url: string,
    schema: ResponseSchema<T>,
    extra: { body?: unknown; idempotencyKey?: string; signal?: AbortSignal },
  ): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' });
    if (extra.body !== undefined) headers.set('Content-Type', 'application/json');
    if (extra.idempotencyKey !== undefined) headers.set('Idempotency-Key', extra.idempotencyKey);
    const traceparent = options.traceparent?.() ?? null;
    if (traceparent !== null) headers.set('traceparent', traceparent);

    let response: Response;
    try {
      response = await doFetch(url, {
        method,
        headers,
        credentials: 'same-origin',
        ...(extra.body === undefined ? {} : { body: JSON.stringify(extra.body) }),
        ...(extra.signal === undefined ? {} : { signal: extra.signal }),
      });
    } catch (error) {
      if (extra.signal?.aborted === true) throw error;
      throw networkError(error);
    }
    if (!response.ok) throw await apiErrorFromResponse(response, now());

    const text = await response.text();
    let payload: unknown = undefined;
    if (text !== '') {
      try {
        payload = JSON.parse(text);
      } catch (error) {
        throw invalidResponseError(response, error);
      }
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw invalidResponseError(response);
    return parsed.data;
  }

  function reported(method: string, error: unknown): unknown {
    if (isApiError(error)) options.onError?.(error, { method });
    return error;
  }

  return {
    async read(request) {
      const url = `${baseUrl}${request.path}${queryString(request.query)}`;
      try {
        return await send('GET', url, request.schema, request.signal === undefined ? {} : { signal: request.signal });
      } catch (error) {
        throw reported('GET', error);
      }
    },

    async write(request) {
      const url = `${baseUrl}${request.path}`;
      const idempotencyKey = request.idempotencyKey ?? createKey();
      const attempts = request.maxAttempts ?? maxWriteAttempts;
      const extra = {
        idempotencyKey,
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      };
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await send(request.method, url, request.schema, extra);
        } catch (error) {
          if (attempt >= attempts || !isRetryable(error)) throw reported(request.method, error);
          await wait(backoffMs(attempt + 1));
        }
      }
    },
  };
}
