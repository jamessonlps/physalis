import './zod-runtime.ts';
import { z } from 'zod';
import { EmailAddress, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './auth.ts';
import { DEFAULT_LOCALE, Locale } from './locale.ts';
import { StructureName } from './structure.ts';
import { IanaTimeZone } from './time-zone.ts';

const CurrentPassword = z.string().min(1).max(PASSWORD_MAX_LENGTH);
const NewPassword = z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

export const ChangePasswordInput = z.object({ currentPassword: CurrentPassword, newPassword: NewPassword });
export type ChangePasswordInput = z.input<typeof ChangePasswordInput>;

export const RevokedCredentials = z.object({
  sessions: z.number().int().nonnegative(),
  mcpTokens: z.number().int().nonnegative(),
  agentSessions: z.number().int().nonnegative(),
});
export type RevokedCredentials = z.infer<typeof RevokedCredentials>;

export const ChangePasswordResponse = z.object({ revoked: RevokedCredentials });
export type ChangePasswordResponse = z.infer<typeof ChangePasswordResponse>;

export const UpdateProfileInput = z.object({
  name: StructureName.optional(),
  email: EmailAddress.optional(),
  timezone: IanaTimeZone.optional(),
  locale: Locale.optional(),
  currentPassword: CurrentPassword.optional(),
});
export type UpdateProfileInput = z.input<typeof UpdateProfileInput>;
export type ParsedUpdateProfileInput = z.output<typeof UpdateProfileInput>;

export const FirstAccessInput = z.object({
  name: StructureName,
  email: EmailAddress,
  password: NewPassword,
  workspaceName: StructureName,
  timezone: IanaTimeZone,
  locale: Locale.default(DEFAULT_LOCALE),
});
export type FirstAccessInput = z.input<typeof FirstAccessInput>;
export type ParsedFirstAccessInput = z.output<typeof FirstAccessInput>;

export const FirstAccessStatus = z.object({ open: z.boolean() });
export type FirstAccessStatus = z.infer<typeof FirstAccessStatus>;
