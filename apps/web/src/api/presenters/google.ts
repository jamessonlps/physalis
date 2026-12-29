import { m } from '@physalis/i18n';
import type { GoogleSignInError } from '@physalis/contracts';

const PHRASES: Record<GoogleSignInError, () => string> = {
  invalid_state: () => m.auth.googleInvalid,
  invalid_token: () => m.auth.googleInvalid,
  cancelled: () => m.auth.googleCancelled,
  email_not_verified: () => m.auth.googleNotVerified,
  no_linked_account: () => m.auth.googleNoAccount,
  first_access_open: () => m.auth.googleFirstAccessOpen,
  provider_unavailable: () => m.auth.googleUnavailable,
};

export function googleErrorPhrase(code: GoogleSignInError): string {
  return PHRASES[code]();
}
