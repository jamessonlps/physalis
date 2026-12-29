import './zod-runtime.ts';
import { z } from 'zod';
import { EmailAddress } from './auth.ts';

export const AuthProviders = z.object({ google: z.boolean() });
export type AuthProviders = z.infer<typeof AuthProviders>;

export const GOOGLE_SIGN_IN_ERRORS = [
  'invalid_state',
  'invalid_token',
  'cancelled',
  'email_not_verified',
  'no_linked_account',
  'first_access_open',
  'provider_unavailable',
] as const;
export const GoogleSignInError = z.enum(GOOGLE_SIGN_IN_ERRORS);
export type GoogleSignInError = z.infer<typeof GoogleSignInError>;

export const IdentityLoginInput = z.object({
  provider: z.literal('google'),
  subject: z.string().min(1).max(255),
  email: EmailAddress.nullable(),
  emailVerified: z.boolean(),
});
export type IdentityLoginInput = z.input<typeof IdentityLoginInput>;
export type ParsedIdentityLoginInput = z.output<typeof IdentityLoginInput>;
