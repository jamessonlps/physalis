import type { DomainError } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseChangePasswordInput, parseFirstAccessInput, parseUpdateProfileInput } from './profile.ts';

const EMAIL = 'dev@physalis.local';

function refusal(run: () => unknown): DomainError {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:profile-rules] the rules of the profile, of the password change and of first access', () => {
  it('[core:profile-rules] a body without name, email nor time zone is empty_patch, even with only the current password', () => {
    expect(refusal(() => parseUpdateProfileInput({}, EMAIL))).toEqual({ kind: 'validation', issues: [{ path: [], code: 'empty_patch' }] });
    expect(refusal(() => parseUpdateProfileInput({ currentPassword: 'x' }, EMAIL))).toEqual({ kind: 'validation', issues: [{ path: [], code: 'empty_patch' }] });
  });

  it('[core:profile-rules] a new email without the current password is current_password_required; the same email does not ask for a password', () => {
    expect(refusal(() => parseUpdateProfileInput({ email: 'new@example.test' }, EMAIL))).toEqual({
      kind: 'validation',
      issues: [{ path: ['currentPassword'], code: 'current_password_required' }],
    });
    expect(parseUpdateProfileInput({ email: ' DEV@physalis.local ', timezone: 'UTC' }, EMAIL)).toEqual({ timezone: 'UTC' });
    expect(parseUpdateProfileInput({ email: ' New@Example.test', currentPassword: 'current-password' }, EMAIL)).toEqual({
      email: 'new@example.test',
      currentPassword: 'current-password',
    });
  });

  it('[core:profile-rules] the name loses its edge spaces, and only a space is too_small on name, without the value', () => {
    expect(parseUpdateProfileInput({ name: '  Ana Lima  ' }, EMAIL)).toEqual({ name: 'Ana Lima' });
    const error = refusal(() => parseUpdateProfileInput({ name: '   ' }, EMAIL));
    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['name'], code: 'too_small' }] });
    expect(JSON.stringify(error)).not.toContain('   ');
  });

  it('[core:profile-rules] an invalid time zone and a malformed email give validation on the field, without the value', () => {
    const zone = refusal(() => parseUpdateProfileInput({ timezone: '+03:00' }, EMAIL));
    expect(zone).toEqual({ kind: 'validation', issues: [{ path: ['timezone'], code: 'custom' }] });
    expect(JSON.stringify(zone)).not.toContain('+03:00');
    expect(refusal(() => parseUpdateProfileInput({ email: 'no-at-sign', currentPassword: 'x' }, EMAIL))).toEqual({
      kind: 'validation',
      issues: [{ path: ['email'], code: 'invalid_format' }],
    });
  });

  it('[core:profile-rules] the new password in the change must have 12 to 1024 characters, and the current one cannot be missing', () => {
    expect(parseChangePasswordInput({ currentPassword: 'a', newPassword: 'b'.repeat(12) })).toEqual({ currentPassword: 'a', newPassword: 'b'.repeat(12) });
    expect(refusal(() => parseChangePasswordInput({ currentPassword: '', newPassword: 'short' }))).toEqual({
      kind: 'validation',
      issues: [
        { path: ['currentPassword'], code: 'too_small' },
        { path: ['newPassword'], code: 'too_small' },
      ],
    });
  });

  it('[core:profile-rules] first access normalizes the email and requires the IANA time zone', () => {
    const input = { name: ' Ana ', email: ' Ana@Example.TEST', password: 'p'.repeat(12), workspaceName: 'Home', timezone: 'Europe/Lisbon' };
    expect(parseFirstAccessInput(input)).toEqual({ ...input, name: 'Ana', email: 'ana@example.test', locale: 'en' });
    expect(parseFirstAccessInput({ ...input, locale: 'pt-BR' }).locale).toBe('pt-BR');
    expect(parseUpdateProfileInput({ locale: 'pt-BR' }, EMAIL)).toEqual({ locale: 'pt-BR' });
    expect(refusal(() => parseFirstAccessInput({ ...input, timezone: 'garbage' }))).toEqual({ kind: 'validation', issues: [{ path: ['timezone'], code: 'custom' }] });
  });
});
