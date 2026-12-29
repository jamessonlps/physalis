import { isApiError } from '../core/errors';

export type SignInFailure =
  | { kind: 'invalid-credentials' }
  | { kind: 'too-many-attempts'; retryAfterMinutes: number | null }
  | { kind: 'unavailable' };

export function signInFailureOf(error: unknown): SignInFailure {
  if (!isApiError(error)) return { kind: 'unavailable' };
  if (error.kind === 'unauthenticated' || error.kind === 'validation') return { kind: 'invalid-credentials' };
  if (error.kind === 'rate-limited') {
    const seconds = error.retryAfterSeconds;
    return { kind: 'too-many-attempts', retryAfterMinutes: seconds === null ? null : Math.max(1, Math.ceil(seconds / 60)) };
  }
  return { kind: 'unavailable' };
}
