import {
  ChangePasswordInput,
  FirstAccessInput,
  UpdateProfileInput,
  validation,
  type Locale,
  type ParsedFirstAccessInput,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

export const INVALID_CURRENT_PASSWORD = validation([{ path: ['currentPassword'], code: 'invalid_current_password' }]);
export const SAME_PASSWORD = validation([{ path: ['newPassword'], code: 'same_password' }]);
export const CURRENT_PASSWORD_REQUIRED = validation([{ path: ['currentPassword'], code: 'current_password_required' }]);
export const EMPTY_PATCH = validation([{ path: [], code: 'empty_patch' }]);

export function parseChangePasswordInput(input: unknown): { currentPassword: string; newPassword: string } {
  return parseOrFail(ChangePasswordInput, input);
}

export interface ProfilePatch {
  readonly name?: string;
  readonly email?: string;
  readonly timezone?: string;
  readonly locale?: Locale;
  readonly currentPassword?: string;
}

export function parseUpdateProfileInput(input: unknown, currentEmail: string): ProfilePatch {
  const parsed = parseOrFail(UpdateProfileInput, input);
  if (parsed.name === undefined && parsed.email === undefined && parsed.timezone === undefined && parsed.locale === undefined) {
    throw new DomainFailure(EMPTY_PATCH);
  }
  const { name, email, timezone, locale, currentPassword } = parsed;
  const base = {
    ...(name === undefined ? {} : { name }),
    ...(timezone === undefined ? {} : { timezone }),
    ...(locale === undefined ? {} : { locale }),
  };
  if (email === undefined || email === currentEmail) return base;
  if (currentPassword === undefined) throw new DomainFailure(CURRENT_PASSWORD_REQUIRED);
  return { ...base, email, currentPassword };
}

export function parseFirstAccessInput(input: unknown): ParsedFirstAccessInput {
  return parseOrFail(FirstAccessInput, input);
}
