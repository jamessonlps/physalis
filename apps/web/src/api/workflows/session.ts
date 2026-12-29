import { isApiError } from '../core/errors';

export function alreadySignedOut(error: unknown): boolean {
  return isApiError(error) && error.kind === 'unauthenticated';
}
