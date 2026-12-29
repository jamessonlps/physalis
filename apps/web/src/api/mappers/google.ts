import { GOOGLE_SIGN_IN_ERRORS, type GoogleSignInError } from '@physalis/contracts';

export function googleErrorOf(value: unknown): GoogleSignInError | null {
  return GOOGLE_SIGN_IN_ERRORS.find((code) => code === value) ?? null;
}
