import { it, expect, describe } from 'vitest';

import { ApiError, networkError } from '../core/errors';
import { alreadySignedOut } from './session';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('user session', () => {

  it('signing out with a 401 counts as signed out (the session was already invalid); network and 5xx do not, the session may stay open', () => {
    expect(alreadySignedOut(new ApiError({ kind: 'unauthenticated', status: 401, traceId: TRACE }))).toBe(true);
    expect(alreadySignedOut(networkError(null))).toBe(false);
    expect(alreadySignedOut(new ApiError({ kind: 'unavailable', status: 500, traceId: TRACE }))).toBe(false);
    expect(alreadySignedOut(new Error('another thing'))).toBe(false);
  });
});
