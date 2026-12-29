import { describe, expect, it } from 'vitest';

import { ApiError, networkError, type ApiErrorKind } from './errors';
import { routeForError, routeForQueryError, safeReturnPath } from './routing';

const error = (kind: ApiErrorKind, status: number) => new ApiError({ kind, status, traceId: null });

describe('where an API error leads', () => {
  it('[web:api-errors] 401 with an open session leads to the expired session; without a session, straight to sign-in', () => {
    expect(routeForError(error('unauthenticated', 401), { known: true })).toBe('/state/session-expired');
    expect(routeForError(error('unauthenticated', 401), { known: false })).toBe('/sign-in');
  });

  it('[web:api-errors] network and 5xx lead to the unavailable server', () => {
    expect(routeForError(networkError(new TypeError('fetch failed')), { known: true })).toBe('/state/server-unavailable');
    expect(routeForError(error('unavailable', 503), { known: false })).toBe('/state/server-unavailable');
  });

  it('[web:api-errors] 409, 422, 404, 429 and a response outside the contract stay with the container', () => {
    for (const [kind, status] of [
      ['conflict', 409],
      ['validation', 422],
      ['not-found', 404],
      ['rate-limited', 429],
      ['forbidden', 403],
      ['rejected', 413],
      ['invalid-response', 200],
    ] as const) {
      expect(routeForError(error(kind, status), { known: true })).toBeNull();
    }
    expect(routeForError(new Error('programming error'), { known: true })).toBeNull();
  });

  it('[web-api:401-in-palette] with unauthenticated-only, the 401 leads to the expired session with a known session and to sign-in without one', () => {
    const meta = { routeOnError: 'unauthenticated-only' };

    expect(routeForQueryError(error('unauthenticated', 401), { known: true }, meta)).toBe('/state/session-expired');
    expect(routeForQueryError(error('unauthenticated', 401), { known: false }, meta)).toBe('/sign-in');
  });

  it('[web-api:query-local-error] with unauthenticated-only, network and 5xx stay on screen; with false nothing navigates; without the meta, everything as before', () => {
    const only = { routeOnError: 'unauthenticated-only' };
    const never = { routeOnError: false };
    const network = networkError(new TypeError('fetch failed'));
    const unavailable = error('unavailable', 503);
    const unauthenticated = error('unauthenticated', 401);

    expect(routeForQueryError(network, { known: true }, only)).toBeNull();
    expect(routeForQueryError(unavailable, { known: true }, only)).toBeNull();
    expect(routeForQueryError(error('conflict', 409), { known: true }, only)).toBeNull();
    for (const failure of [network, unavailable, unauthenticated]) {
      expect(routeForQueryError(failure, { known: true }, never)).toBeNull();
      expect(routeForQueryError(failure, { known: false }, never)).toBeNull();
    }
    for (const meta of [undefined, {}, { otherOne: 1 }]) {
      expect(routeForQueryError(network, { known: true }, meta)).toBe('/state/server-unavailable');
      expect(routeForQueryError(unavailable, { known: false }, meta)).toBe('/state/server-unavailable');
      expect(routeForQueryError(unauthenticated, { known: true }, meta)).toBe('/state/session-expired');
      expect(routeForQueryError(unauthenticated, { known: false }, meta)).toBe('/sign-in');
      expect(routeForQueryError(error('not-found', 404), { known: true }, meta)).toBeNull();
    }
  });

  it('the return address only accepts paths of the app itself, outside the sign-in and state screens', () => {
    expect(safeReturnPath('/lists/abc/board?task=TASK-12')).toBe('/lists/abc/board?task=TASK-12');
    expect(safeReturnPath('/')).toBe('/');
    expect(safeReturnPath('/inbox')).toBe('/inbox');
    expect(safeReturnPath('//other.site/x')).toBeNull();
    expect(safeReturnPath('https://other.site')).toBeNull();
    expect(safeReturnPath('/\\other.site')).toBeNull();
    expect(safeReturnPath('/sign-in')).toBeNull();
    expect(safeReturnPath('/sign-in?from=/')).toBeNull();
    expect(safeReturnPath('/sign-out')).toBeNull();
    expect(safeReturnPath('/state/server-unavailable')).toBeNull();
    expect(safeReturnPath(undefined)).toBeNull();
    expect(safeReturnPath(42)).toBeNull();
  });
});
