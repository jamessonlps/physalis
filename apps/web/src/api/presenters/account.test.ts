import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError, isApiError } from '../core/errors';
import { changePassword, updateProfile, firstAccess } from '../endpoints/account';
import { passwordChangeFailureOf, profileFailureOf, firstAccessFailureOf, retryPhrase } from './account';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function recordingClient(reply: () => Response) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(reply());
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const refusal = (status: number, code: string, details?: unknown, headers: Record<string, string> = {}) =>
  json(status, { error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, headers);
const invalid = (...issues: { path: (string | number)[]; code: string }[]) => refusal(422, 'validation', { issues });

async function errorFrom(run: () => Promise<unknown>): Promise<ApiError> {
  try {
    await run();
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('should fail');
}

describe('[web-api:account] the account through the API', () => {

  it('[web-api:account] the password change translates the wrong current password, the same new one, the lock with minutes and the rest', async () => {
    const run = async (reply: () => Response) => passwordChangeFailureOf(await errorFrom(() => changePassword(recordingClient(reply).api, { currentPassword: 'a', newPassword: 'b'.repeat(12) })));

    expect(await run(invalid({ path: ['currentPassword'], code: 'invalid_current_password' }))).toBe('wrong-password');
    expect(await run(invalid({ path: ['newPassword'], code: 'same_password' }))).toBe('same-password');
    expect(await run(invalid({ path: ['body', 'newPassword'], code: 'too_small' }))).toBe('unavailable');
    expect(await run(refusal(429, 'rate_limited', undefined, { 'Retry-After': '61' }))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: 2 });
    expect(await run(refusal(429, 'rate_limited'))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: null });
    expect(await run(refusal(500, 'internal'))).toBe('unavailable');
    expect(passwordChangeFailureOf(new Error('other'))).toBe('unavailable');
  });

  it('[web-api:account] the profile translates the current password, the repeated or invalid e-mail, the lock and the rest, each in its own field', async () => {
    const run = async (reply: () => Response) =>
      profileFailureOf(await errorFrom(() => updateProfile(recordingClient(reply).api, { name: 'Ana', email: 'new@example.com', timeZone: 'UTC', locale: 'pt-BR' }, 'old@example.com')));

    expect(await run(invalid({ path: ['currentPassword'], code: 'invalid_current_password' }))).toEqual({
      field: 'currentPassword',
      message: 'The current password is wrong. Nothing was changed.',
    });
    expect(await run(invalid({ path: ['currentPassword'], code: 'current_password_required' }))).toEqual({
      field: 'currentPassword',
      message: 'To change the email, enter the password you use today.',
    });
    expect(await run(invalid({ path: ['email'], code: 'email_taken' }))).toEqual({ field: 'email', message: 'An account with this email already exists.' });
    expect(await run(invalid({ path: ['body', 'email'], code: 'invalid_format' }))).toEqual({ field: 'email', message: 'Enter the full email address, such as you@example.com.' });
    expect(await run(refusal(429, 'rate_limited', undefined, { 'Retry-After': '30' }))).toEqual({
      field: 'currentPassword',
      message: 'Too many attempts with the current password. Try again in 1 minute.',
    });
    expect(await run(invalid({ path: [], code: 'empty_patch' }))).toEqual({ field: null, message: "Your profile wasn't saved. Check the fields and try again." });
    expect(await run(refusal(403, 'forbidden'))).toMatchObject({ field: null });
    expect(profileFailureOf(new Error('network'))).toEqual({ field: null, message: "Your profile wasn't saved: the server didn't respond. Try again." });
  });

  it('[web-api:account] the first access translates the 404 into already done, the 429 into minutes and the 422 into the screen field', async () => {
    const input = { name: 'Ana', email: 'ana@example.com', password: 'long-test-password', workspace: 'Home', timeZone: 'UTC' };
    const run = async (reply: () => Response) => firstAccessFailureOf(await errorFrom(() => firstAccess(recordingClient(reply).api, input, 'pt-BR')));

    expect(await run(refusal(404, 'not_found'))).toEqual({ kind: 'already-done' });
    expect(await run(refusal(429, 'rate_limited', undefined, { 'Retry-After': '300' }))).toEqual({ kind: 'too-many-attempts', retryAfterMinutes: 5 });
    expect(await run(invalid({ path: ['email'], code: 'email_taken' }))).toEqual({ kind: 'field', field: 'email', message: 'An account with this email already exists.' });
    expect(await run(invalid({ path: ['body', 'workspaceName'], code: 'too_big' }))).toEqual({
      kind: 'field',
      field: 'workspace',
      message: 'Give the workspace a name, up to 200 characters.',
    });
    expect(await run(invalid({ path: ['body', 'password'], code: 'too_small' }))).toMatchObject({ kind: 'field', field: 'password' });
    expect(await run(invalid({ path: ['body', 'name'], code: 'too_small' }))).toMatchObject({ kind: 'field', field: 'name' });
    expect(await run(invalid({ path: ['body', 'email'], code: 'invalid_format' }))).toMatchObject({ kind: 'field', field: 'email' });
    expect(await run(invalid({ path: ['body', 'timezone'], code: 'custom' }))).toEqual({ kind: 'form', message: 'Pick a time zone from the list and try again.' });
    expect(await run(refusal(403, 'forbidden'))).toEqual({ kind: 'unavailable' });
    expect(firstAccessFailureOf('nothing')).toEqual({ kind: 'unavailable' });
  });

  it('[web-api:account] the wait sentence uses "minute" or "minutes", or "in a moment" without the time', () => {
    expect(retryPhrase(1)).toBe('Try again in 1 minute.');
    expect(retryPhrase(5)).toBe('Try again in 5 minutes.');
    expect(retryPhrase(null)).toBe('Try again shortly.');
  });
});
