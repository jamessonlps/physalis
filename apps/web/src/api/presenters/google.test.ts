import { it, expect, describe } from 'vitest';
import { GOOGLE_SIGN_IN_ERRORS } from '@physalis/contracts';

import { googleErrorPhrase } from './google';

describe('[web-api:google-error-phrase] the sentence for each return code', () => {
  it('[web-api:google-error-phrase] each code in the list has its own sentence', () => {
    expect(Object.fromEntries(GOOGLE_SIGN_IN_ERRORS.map((code) => [code, googleErrorPhrase(code)]))).toEqual({
      invalid_state: "Couldn't confirm sign-in with Google. Try again.",
      invalid_token: "Couldn't confirm sign-in with Google. Try again.",
      cancelled: 'You cancelled sign-in with Google.',
      email_not_verified: "Google hasn't confirmed your email yet.",
      no_linked_account: "This Google account isn't linked to any account here.",
      first_access_open: 'There is no account yet. Create the first one in First-time setup.',
      provider_unavailable: "Google didn't respond. Try again in a moment.",
    });
  });
});
