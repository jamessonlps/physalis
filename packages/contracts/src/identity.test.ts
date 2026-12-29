import { describe, expect, it } from 'vitest';
import { AuthProviders, GOOGLE_SIGN_IN_ERRORS, GoogleSignInError, IdentityLoginInput } from './index.ts';

const BASE = { provider: 'google', subject: '1234567890', email: 'ana@example.test', emailVerified: true } as const;

describe('[core:identity-link-rule] the identity login contract', () => {
  it('[core:identity-link-rule] normalizes the email (spaces and case) only in the contract', () => {
    expect(IdentityLoginInput.parse({ ...BASE, email: '  Ana@Example.TEST ' }).email).toBe('ana@example.test');
  });

  it('[core:identity-link-rule] accepts a null email and refuses a malformed email', () => {
    expect(IdentityLoginInput.parse({ ...BASE, email: null }).email).toBeNull();
    expect(IdentityLoginInput.safeParse({ ...BASE, email: 'no-at-sign' }).success).toBe(false);
    expect(IdentityLoginInput.safeParse({ ...BASE, email: undefined }).success).toBe(false);
  });

  it('[core:identity-link-rule] the subject is 1 to 255 characters and the provider is only google', () => {
    expect(IdentityLoginInput.safeParse({ ...BASE, subject: '' }).success).toBe(false);
    expect(IdentityLoginInput.safeParse({ ...BASE, subject: 'x'.repeat(255) }).success).toBe(true);
    expect(IdentityLoginInput.safeParse({ ...BASE, subject: 'x'.repeat(256) }).success).toBe(false);
    expect(IdentityLoginInput.safeParse({ ...BASE, provider: 'github' }).success).toBe(false);
  });

  it('[core:identity-link-rule] email_verified is a boolean: the string "true" does not pass here', () => {
    expect(IdentityLoginInput.safeParse({ ...BASE, emailVerified: 'true' }).success).toBe(false);
  });

  it('[core:identity-link-rule] the refusal codes and the providers', () => {
    expect(GOOGLE_SIGN_IN_ERRORS).toEqual([
      'invalid_state',
      'invalid_token',
      'cancelled',
      'email_not_verified',
      'no_linked_account',
      'first_access_open',
      'provider_unavailable',
    ]);
    expect(GoogleSignInError.safeParse('other').success).toBe(false);
    expect(AuthProviders.parse({ google: true })).toEqual({ google: true });
  });
});
