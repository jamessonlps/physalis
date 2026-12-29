import { m } from '@physalis/i18n';
import type { ValidationIssue } from '@physalis/contracts';

import { isApiError, type ApiError } from '../core/errors';

function minutesOf(error: ApiError): number | null {
  const seconds = error.retryAfterSeconds;
  return seconds === null ? null : Math.max(1, Math.ceil(seconds / 60));
}

export function retryPhrase(minutes: number | null): string {
  return minutes === null ? m.account.retryShortly : m.account.retryIn({ minutes });
}

export function tooManyPasswordText(minutes: number | null): string {
  return minutes === null ? m.account.tooManyPasswordShortly : m.account.tooManyPasswordIn({ minutes });
}

export function tooManyFirstAccessText(minutes: number | null): string {
  return minutes === null ? m.auth.tooManyFirstAccessShortly : m.auth.tooManyFirstAccessIn({ minutes });
}

function issueOf(error: ApiError, field: string): ValidationIssue | undefined {
  return error.issues.find((issue) => issue.path.filter((part) => part !== 'body')[0] === field);
}

export type PasswordChangeFailure =
  | 'wrong-password'
  | 'same-password'
  | 'unavailable'
  | { kind: 'too-many-attempts'; retryAfterMinutes: number | null };

export function passwordChangeFailureOf(error: unknown): PasswordChangeFailure {
  if (!isApiError(error)) return 'unavailable';
  if (error.kind === 'rate-limited') return { kind: 'too-many-attempts', retryAfterMinutes: minutesOf(error) };
  if (error.kind !== 'validation') return 'unavailable';
  if (issueOf(error, 'currentPassword')?.code === 'invalid_current_password') return 'wrong-password';
  if (issueOf(error, 'newPassword')?.code === 'same_password') return 'same-password';
  return 'unavailable';
}

export interface ProfileFailure {
  field: 'email' | 'currentPassword' | null;
  message: string;
}

export function profileFailureOf(error: unknown): ProfileFailure {
  if (!isApiError(error)) return { field: null, message: m.account.profileNoResponse };
  if (error.kind === 'rate-limited') {
    return { field: 'currentPassword', message: tooManyPasswordText(minutesOf(error)) };
  }
  if (error.kind === 'validation') {
    const password = issueOf(error, 'currentPassword')?.code;
    if (password === 'invalid_current_password') return { field: 'currentPassword', message: m.account.wrongCurrentPassword };
    if (password !== undefined) return { field: 'currentPassword', message: m.account.passwordNeededForEmail };
    const email = issueOf(error, 'email')?.code;
    if (email === 'email_taken') return { field: 'email', message: m.account.emailTaken };
    if (email !== undefined) return { field: 'email', message: m.account.emailFormat };
  }
  return { field: null, message: m.account.profileNotSavedCheck };
}

export type FirstAccessField = 'name' | 'email' | 'password' | 'workspace';

export type FirstAccessFailure =
  | { kind: 'field'; field: FirstAccessField; message: string }
  | { kind: 'form'; message: string }
  | { kind: 'already-done' }
  | { kind: 'too-many-attempts'; retryAfterMinutes: number | null }
  | { kind: 'unavailable' };

const FIRST_ACCESS_FIELDS: readonly { path: string; field: FirstAccessField; message: string }[] = [
  { path: 'name', field: 'name', message: m.account.nameLength },
  { path: 'email', field: 'email', message: m.account.emailFormat },
  { path: 'password', field: 'password', message: m.account.passwordLength },
  { path: 'workspaceName', field: 'workspace', message: m.account.workspaceNameLength },
];

export function firstAccessFailureOf(error: unknown): FirstAccessFailure {
  if (!isApiError(error)) return { kind: 'unavailable' };
  if (error.kind === 'not-found') return { kind: 'already-done' };
  if (error.kind === 'rate-limited') return { kind: 'too-many-attempts', retryAfterMinutes: minutesOf(error) };
  if (error.kind !== 'validation') return { kind: 'unavailable' };
  if (issueOf(error, 'email')?.code === 'email_taken') return { kind: 'field', field: 'email', message: m.account.emailTaken };
  const refused = FIRST_ACCESS_FIELDS.find((candidate) => issueOf(error, candidate.path) !== undefined);
  if (refused !== undefined) return { kind: 'field', field: refused.field, message: refused.message };
  return { kind: 'form', message: m.account.timeZoneRefused };
}
