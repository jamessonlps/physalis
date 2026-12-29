import { describe, expect, it } from 'vitest';

import {
  apiErrorFromResponse,
  ApiError,
  invalidResponseError,
  isApiError,
  isRetryable,
  logFieldsOf,
  networkError,
  retryAfterSecondsOf,
  shouldRetryQuery,
  writeFailureOf,
} from './errors';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const OTHER_TRACE = '00f067aa0ba902b700f067aa0ba902b7';
const NOW = new Date('2026-11-09T12:00:00Z');

function errorResponse(status: number, error: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { message: 'Server text.', traceId: TRACE, ...error } }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('API errors', () => {
  it('[web:api-errors] 401 becomes unauthenticated with the traceId from the body', async () => {
    const error = await apiErrorFromResponse(errorResponse(401, { code: 'unauthenticated' }), NOW);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'unauthenticated', status: 401, traceId: TRACE, reason: null, issues: [] });
    expect(error.message).toBe("Your session isn't valid.");
  });

  it('[web:api-errors] 409 carries the conflict reason (revision, order) to the container', async () => {
    const revision = await apiErrorFromResponse(errorResponse(409, { code: 'conflict', details: { reason: 'revision' } }), NOW);
    const order = await apiErrorFromResponse(errorResponse(409, { code: 'conflict', details: { reason: 'order' } }), NOW);

    expect(revision).toMatchObject({ kind: 'conflict', status: 409, reason: 'revision', traceId: TRACE, scope: null });
    expect(order).toMatchObject({ kind: 'conflict', reason: 'order' });
  });

  it('[web:api-errors] 403 for a missing permission carries the permission of the connection', async () => {
    const error = await apiErrorFromResponse(errorResponse(403, { code: 'forbidden', details: { scope: 'docs:archive' } }), NOW);

    expect(error).toMatchObject({ kind: 'forbidden', status: 403, scope: 'docs:archive' });
  });

  it('[web:api-errors] 422 carries the invalid fields (issues) with path and code', async () => {
    const issues = [
      { path: ['body', 'title'], code: 'too_small' },
      { path: ['query', 'limit'], code: 'too_big' },
    ];
    const error = await apiErrorFromResponse(errorResponse(422, { code: 'validation', details: { issues } }), NOW);

    expect(error).toMatchObject({ kind: 'validation', status: 422, issues, reason: null, traceId: TRACE });
  });

  it('[web:api-errors] 404 carries the resource that does not exist', async () => {
    const error = await apiErrorFromResponse(errorResponse(404, { code: 'not_found', details: { resource: 'task' } }), NOW);

    expect(error).toMatchObject({ kind: 'not-found', resource: 'task', traceId: TRACE });
  });

  it('[web:api-errors] 403 is forbidden, and 413 and 415 are refused requests', async () => {
    const forbidden = await apiErrorFromResponse(errorResponse(403, { code: 'forbidden' }), NOW);
    const tooLarge = await apiErrorFromResponse(errorResponse(413, { code: 'payload_too_large' }), NOW);
    const mediaType = await apiErrorFromResponse(errorResponse(415, { code: 'unsupported_media_type' }), NOW);

    expect(forbidden.kind).toBe('forbidden');
    expect(tooLarge).toMatchObject({ kind: 'rejected', status: 413 });
    expect(mediaType).toMatchObject({ kind: 'rejected', status: 415 });
  });

  it('[web-api:attachments] the body’s code reaches ApiError.code: the 503 from the storage is told apart from the 503 from the database, and the 413 of the file from the 413 of the body', async () => {
    const storage = await apiErrorFromResponse(errorResponse(503, { code: 'storage_unavailable' }), NOW);
    const database = await apiErrorFromResponse(errorResponse(503, { code: 'unavailable' }), NOW);
    const file = await apiErrorFromResponse(errorResponse(413, { code: 'payload_too_large' }), NOW);
    const noBody = await apiErrorFromResponse(new Response('<html>proxy</html>', { status: 503 }), NOW);

    expect(storage).toMatchObject({ kind: 'unavailable', status: 503, code: 'storage_unavailable', traceId: TRACE });
    expect(database.code).toBe('unavailable');
    expect(file).toMatchObject({ kind: 'rejected', status: 413, code: 'payload_too_large' });
    expect(noBody.code).toBeNull();
    expect(networkError(new TypeError('x')).code).toBeNull();
    expect(invalidResponseError(new Response('{}', { status: 200 })).code).toBeNull();
  });

  it('[web-api:ai-app-adapter] the 502 `ai_failed` keeps the reason, is not "unavailable" and is not retried; the other 502 and 5xx stay unavailable', async () => {
    const failed = await apiErrorFromResponse(errorResponse(502, { code: 'ai_failed', details: { aiFailure: 'timeout' } }), NOW);
    const conflict = await apiErrorFromResponse(errorResponse(409, { code: 'conflict', details: { reason: 'ai_daily_limit' } }), NOW);
    const gateway = await apiErrorFromResponse(errorResponse(502, { code: 'internal' }), NOW);

    expect(failed).toMatchObject({ kind: 'rejected', status: 502, code: 'ai_failed', aiFailure: 'timeout', traceId: TRACE });
    expect(isRetryable(failed)).toBe(false);
    expect(shouldRetryQuery(0, failed)).toBe(false);
    expect(conflict).toMatchObject({ kind: 'conflict', reason: 'ai_daily_limit', aiFailure: null });
    expect(gateway).toMatchObject({ kind: 'unavailable', aiFailure: null });
    expect(isRetryable(gateway)).toBe(true);
    expect(networkError(new TypeError('x')).aiFailure).toBeNull();
  });

  it('[web:api-errors] 429 carries the seconds from Retry-After', async () => {
    const error = await apiErrorFromResponse(errorResponse(429, { code: 'rate_limited' }, { 'Retry-After': '42' }), NOW);

    expect(error).toMatchObject({ kind: 'rate-limited', status: 429, retryAfterSeconds: 42, traceId: TRACE });
  });

  it('[web:api-errors] 429 without Retry-After has no wait time', async () => {
    const error = await apiErrorFromResponse(errorResponse(429, { code: 'rate_limited' }), NOW);

    expect(error).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: null });
  });

  it('[web:api-errors] 5xx in the API format is unavailable with the traceId from the body', async () => {
    const error = await apiErrorFromResponse(errorResponse(500, { code: 'internal' }), NOW);

    expect(error).toMatchObject({ kind: 'unavailable', status: 500, traceId: TRACE });
  });

  it('[web:api-errors] 503 with the unavailable code (the database did not respond) is unavailable with the traceId from the body, and is worth retrying', async () => {
    const error = await apiErrorFromResponse(errorResponse(503, { code: 'unavailable' }, { 'X-Trace-Id': OTHER_TRACE }), NOW);

    expect(error).toMatchObject({ kind: 'unavailable', status: 503, traceId: TRACE });
    expect(error.message).toBe("The API didn't respond.");
    expect(isRetryable(error)).toBe(true);
    expect(writeFailureOf(error)).toEqual({ reason: 'failed', traceId: TRACE });
  });

  it('[web:api-errors] 5xx outside the format (a proxy without the API) is unavailable with the traceId from X-Trace-Id, if there is one', async () => {
    const withHeader = await apiErrorFromResponse(
      new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'X-Trace-Id': OTHER_TRACE } }),
      NOW,
    );
    const empty = await apiErrorFromResponse(new Response(null, { status: 504 }), NOW);

    expect(withHeader).toMatchObject({ kind: 'unavailable', status: 502, traceId: OTHER_TRACE, reason: null });
    expect(empty).toMatchObject({ kind: 'unavailable', status: 504, traceId: null });
  });

  it('[web:api-errors] JSON outside the error format also falls back to the status, without inventing a reason', async () => {
    const error = await apiErrorFromResponse(
      new Response(JSON.stringify({ error: { code: 'conflict', message: 'x', traceId: 'brief' } }), { status: 409 }),
      NOW,
    );

    expect(error).toMatchObject({ kind: 'conflict', status: 409, reason: null, traceId: null });
  });

  it('[web:api-errors] network failure is unavailable with no status or traceId, keeping the cause', () => {
    const cause = new TypeError('fetch failed');
    const error = networkError(cause);

    expect(error).toMatchObject({ kind: 'unavailable', status: null, traceId: null });
    expect(error.cause).toBe(cause);
  });

  it('[web:api-errors] a response outside the contract keeps the status and the X-Trace-Id', () => {
    const error = invalidResponseError(new Response('{}', { status: 200, headers: { 'X-Trace-Id': TRACE } }));

    expect(error).toMatchObject({ kind: 'invalid-response', status: 200, traceId: TRACE });
    expect(error.cause).toBeUndefined();
  });

  it('[web:api-errors] only network and 5xx are worth a new attempt; queries try at most three times', async () => {
    const unavailable = networkError(new TypeError('fetch failed'));
    const conflict = await apiErrorFromResponse(errorResponse(409, { code: 'conflict', details: { reason: 'revision' } }), NOW);
    const unauthenticated = await apiErrorFromResponse(errorResponse(401, { code: 'unauthenticated' }), NOW);

    expect(isRetryable(unavailable)).toBe(true);
    expect(isRetryable(conflict)).toBe(false);
    expect(isRetryable(unauthenticated)).toBe(false);
    expect(isRetryable(new Error('any error'))).toBe(false);

    expect(shouldRetryQuery(0, unavailable)).toBe(true);
    expect(shouldRetryQuery(1, unavailable)).toBe(true);
    expect(shouldRetryQuery(2, unavailable)).toBe(false);
    expect(shouldRetryQuery(0, conflict)).toBe(false);
  });

  it('[web:api-errors] the browser log carries method, status, kind, reason and traceId, and nothing from the user', async () => {
    const error = await apiErrorFromResponse(errorResponse(409, { code: 'conflict', details: { reason: 'revision' } }), NOW);

    expect(logFieldsOf(error, 'PATCH')).toEqual({ method: 'PATCH', status: 409, kind: 'conflict', reason: 'revision', traceId: TRACE });
  });

  it('isApiError separates the API’s errors from the others', () => {
    expect(isApiError(networkError(null))).toBe(true);
    expect(isApiError(new Error('other'))).toBe(false);
    expect(isApiError('text')).toBe(false);
  });

  it('Retry-After accepts seconds and HTTP dates; absent, empty or unreadable gives null', () => {
    expect(retryAfterSecondsOf('120', NOW)).toBe(120);
    expect(retryAfterSecondsOf(' 5 ', NOW)).toBe(5);
    expect(retryAfterSecondsOf('Mon, 09 Nov 2026 12:01:30 GMT', NOW)).toBe(90);
    expect(retryAfterSecondsOf('Mon, 09 Nov 2026 11:00:00 GMT', NOW)).toBe(0);
    expect(retryAfterSecondsOf(null, NOW)).toBeNull();
    expect(retryAfterSecondsOf('  ', NOW)).toBeNull();
    expect(retryAfterSecondsOf('tomorrow', NOW)).toBeNull();
  });

  it('[web:api-errors] a failed write: 404 is the item that disappeared; the rest carries the API’s traceId for the notice, and an error from outside the API goes without it', () => {
    expect(writeFailureOf(new ApiError({ kind: 'not-found', status: 404, traceId: TRACE }))).toEqual({ reason: 'not-found' });
    expect(writeFailureOf(new ApiError({ kind: 'validation', status: 422, traceId: TRACE }))).toEqual({ reason: 'failed', traceId: TRACE });
    expect(writeFailureOf(networkError(null))).toEqual({ reason: 'failed', traceId: null });
    expect(writeFailureOf(new Error('No active workspace.'))).toEqual({ reason: 'failed', traceId: null });
  });
});
