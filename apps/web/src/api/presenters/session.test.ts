import { it, expect, describe } from 'vitest';

import { ApiError, networkError } from '../core/errors';
import { signInFailureOf } from './session';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('user session', () => {

  it('sign-in refusal: 401 and 422 are wrong credentials; 429 is the lock with the minutes from the API’s Retry-After', () => {
    const at = (kind: ApiError['kind'], retryAfterSeconds: number | null = null) =>
      new ApiError({ kind, status: 0, traceId: TRACE, retryAfterSeconds });

    expect(signInFailureOf(at('unauthenticated'))).toEqual({ kind: 'invalid-credentials' });
    expect(signInFailureOf(at('validation'))).toEqual({ kind: 'invalid-credentials' });
    expect(signInFailureOf(at('rate-limited', 61))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: 2 });
    expect(signInFailureOf(at('rate-limited', 10))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: 1 });
    expect(signInFailureOf(at('rate-limited'))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: null });
    expect(signInFailureOf(networkError(null))).toEqual({ kind: 'unavailable' });
    expect(signInFailureOf(at('forbidden'))).toEqual({ kind: 'unavailable' });
    expect(signInFailureOf(new Error('another thing'))).toEqual({ kind: 'unavailable' });
  });
});
