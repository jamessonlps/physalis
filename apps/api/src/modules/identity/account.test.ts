import { ChangePasswordResponse, ErrorResponse, FirstAccessStatus, MeResponse, validation } from '@physalis/contracts';
import {
  DomainFailure,
  EMAIL_TAKEN,
  INVALID_CURRENT_PASSWORD,
  parseUpdateProfileInput,
  SAME_PASSWORD,
  type ApiCore,
} from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { BEARER, ORIGIN, TOKEN, USER, WORKSPACES, createTestApp, jsonInit, movableClock } from '../../../test-kit/fake-core.ts';

const START = new Date('2026-11-12T12:00:00.000Z');
const RIGHT = 'correct-current-password-fictional';
const NEW = 'new-password-very-long-fictional';
const REVOKED = { revoked: { sessions: 2, mcpTokens: 1, agentSessions: 1 } };
const TAKEN_EMAIL = 'another@example.test';

const changePassword: ApiCore['changePassword'] = (_userId, _token, input) => {
  if (input.currentPassword !== RIGHT) return Promise.reject(new DomainFailure(INVALID_CURRENT_PASSWORD));
  if (input.newPassword === RIGHT) return Promise.reject(new DomainFailure(SAME_PASSWORD));
  return Promise.resolve(REVOKED);
};

const updateProfile: ApiCore['updateProfile'] = (_userId, input) =>
  Promise.resolve().then(() => {
    const patch = parseUpdateProfileInput(input, USER.email);
    if (patch.currentPassword !== undefined && patch.currentPassword !== RIGHT) throw new DomainFailure(INVALID_CURRENT_PASSWORD);
    if (patch.email === TAKEN_EMAIL) throw new DomainFailure(EMAIL_TAKEN);
    return {
      user: { ...USER, email: patch.email ?? USER.email, timezone: patch.timezone ?? USER.timezone, locale: patch.locale ?? USER.locale },
      workspaces: WORKSPACES.map((workspace) => ({ ...workspace, actor: workspace.actor && { ...workspace.actor, name: patch.name ?? workspace.actor.name } })),
    };
  });

function setup(core: Partial<ApiCore> = {}) {
  const clock = movableClock(START);
  const test = createTestApp({ core, clock });
  const advance = (ms: number) => {
    clock.set(new Date(clock.now().getTime() + ms));
  };
  return { ...test, advance };
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:current-password-limited] POST /auth/password', () => {
  const post = (app: ReturnType<typeof setup>['app'], body: unknown, headers: Record<string, string> = BEARER) =>
    app.request('/auth/password', jsonInit(body, headers));

  it('[api:current-password-limited] requires a session: without a token it is 401, and the core is not called', async () => {
    const spy = vi.fn(changePassword);
    const { app } = setup({ changePassword: spy });

    const response = await post(app, { currentPassword: RIGHT, newPassword: NEW }, { Origin: ORIGIN });

    expect(response.status).toBe(401);
    expect(spy).not.toHaveBeenCalled();
  });

  it('[api:current-password-limited] success returns 200 with the counts; the core receives the user, the session token and the time', async () => {
    const spy = vi.fn(changePassword);
    const { app } = setup({ changePassword: spy });

    const response = await post(app, { currentPassword: RIGHT, newPassword: NEW });

    expect(response.status).toBe(200);
    expect(ChangePasswordResponse.parse(await response.json())).toEqual(REVOKED);
    expect(spy).toHaveBeenCalledWith(USER.id, TOKEN, { currentPassword: RIGHT, newPassword: NEW }, START);
  });

  it('[api:current-password-limited] wrong current password is 422 at currentPassword (never 401) and counts; the sixth attempt is 429 without checking the password', async () => {
    const spy = vi.fn(changePassword);
    const { app, logs } = setup({ changePassword: spy });

    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await post(app, { currentPassword: `wrong-${String(i)}`, newPassword: NEW })).status);
    const first = await post(app, { currentPassword: 'wrong', newPassword: NEW });
    const blocked = await post(app, { currentPassword: RIGHT, newPassword: NEW });

    expect(statuses).toEqual([422, 422, 422, 422, 422]);
    expect(first.status).toBe(429);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('300');
    expect(await errorOf(blocked)).toMatchObject({ code: 'rate_limited', message: 'Too many attempts with the current password. Try again later.' });
    expect(spy).toHaveBeenCalledTimes(5);
    const blockLogs = logs.parsed().filter((line) => JSON.stringify(line).includes('password change blocked'));
    expect(blockLogs).toEqual([expect.objectContaining({ msg: 'password change blocked for too many attempts' })]);
    expect(logs.text()).not.toContain('wrong');
    expect(logs.text()).not.toContain(RIGHT);
  });

  it('[api:current-password-limited] the 422 for a wrong password carries the path and the code, without the password', async () => {
    const { app } = setup({ changePassword });

    const response = await post(app, { currentPassword: 'wrong-for-real', newPassword: NEW });

    const text = await response.text();
    expect(ErrorResponse.parse(JSON.parse(text)).error.details).toEqual({ issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] });
    expect(text).not.toContain('wrong-for-real');
  });

  it('[api:current-password-limited] Retry-After counts down with the clock and the lockout ends', async () => {
    const { app, advance } = setup({ changePassword });
    for (let i = 0; i < 5; i += 1) await post(app, { currentPassword: 'wrong', newPassword: NEW });

    advance(200_000);
    const still = await post(app, { currentPassword: RIGHT, newPassword: NEW });
    advance(100_000);
    const released = await post(app, { currentPassword: RIGHT, newPassword: NEW });

    expect(still.headers.get('Retry-After')).toBe('100');
    expect(released.status).toBe(200);
  });

  it('[api:current-password-limited] a new password equal to the current one is 422 at newPassword and does not count', async () => {
    const { app } = setup({ changePassword });
    for (let i = 0; i < 4; i += 1) await post(app, { currentPassword: 'wrong', newPassword: NEW });

    const same = await post(app, { currentPassword: RIGHT, newPassword: RIGHT });
    const fifth = await post(app, { currentPassword: 'wrong', newPassword: NEW });

    expect(same.status).toBe(422);
    expect((await errorOf(same)).details).toEqual({ issues: [{ path: ['newPassword'], code: 'same_password' }] });
    expect(fifth.status).toBe(422);
    expect((await post(app, { currentPassword: RIGHT, newPassword: NEW })).status).toBe(429);
  });

  it('[api:current-password-limited] an invalid request (short new password) is 422 from the route, without calling the core or counting', async () => {
    const spy = vi.fn(changePassword);
    const { app } = setup({ changePassword: spy });
    for (let i = 0; i < 4; i += 1) await post(app, { currentPassword: 'wrong', newPassword: NEW });

    const invalid = await post(app, { currentPassword: 'wrong', newPassword: 'short' });

    expect(invalid.status).toBe(422);
    expect((await errorOf(invalid)).details).toEqual({ issues: [{ path: ['body', 'newPassword'], code: 'too_small' }] });
    expect(spy).toHaveBeenCalledTimes(4);
    expect((await post(app, { currentPassword: RIGHT, newPassword: NEW })).status).toBe(200);
  });

  it('[api:current-password-limited] success resets the count: four errors, the success and four more errors do not lock out', async () => {
    const { app } = setup({ changePassword });
    for (let i = 0; i < 4; i += 1) await post(app, { currentPassword: 'wrong', newPassword: NEW });

    expect((await post(app, { currentPassword: RIGHT, newPassword: NEW })).status).toBe(200);
    for (let i = 0; i < 4; i += 1) expect((await post(app, { currentPassword: 'wrong', newPassword: NEW })).status).toBe(422);
    expect((await post(app, { currentPassword: RIGHT, newPassword: NEW })).status).toBe(200);
  });

  it('[api:current-password-limited] an Origin outside the list is 403, before the session and the core', async () => {
    const spy = vi.fn(changePassword);
    const { app } = setup({ changePassword: spy });

    const response = await post(app, { currentPassword: RIGHT, newPassword: NEW }, { ...BEARER, Origin: 'https://other.example' });

    expect(response.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it('[api:current-password-limited] an unexpected core error is 500 and does not count as a wrong password', async () => {
    const { app } = setup({ changePassword: () => Promise.reject(new Error('database down')) });
    for (let i = 0; i < 5; i += 1) expect((await post(app, { currentPassword: 'wrong', newPassword: NEW })).status).toBe(500);
  });
});

describe('[api:profile-patch] PATCH /me', () => {
  const patch = (app: ReturnType<typeof setup>['app'], body: unknown, headers: Record<string, string> = BEARER) =>
    app.request('/me', { ...jsonInit(body, headers), method: 'PATCH' });

  it('[api:profile-patch] requires a session', async () => {
    const { app } = setup({ updateProfile });

    expect((await patch(app, { name: 'Ana' }, { Origin: ORIGIN })).status).toBe(401);
  });

  it('[api:profile-patch] returns the updated MeResponse: name, timezone and email with the current password', async () => {
    const spy = vi.fn(updateProfile);
    const { app } = setup({ updateProfile: spy });

    const response = await patch(app, { name: 'Ana Lima', timezone: 'Europe/Lisbon', email: ' New@Example.test', currentPassword: RIGHT });

    expect(response.status).toBe(200);
    const me = MeResponse.parse(await response.json());
    expect(me.user).toEqual({ ...USER, email: 'new@example.test', timezone: 'Europe/Lisbon' });
    expect(me.workspaces[0]?.actor?.name).toBe('Ana Lima');
    expect(spy).toHaveBeenCalledWith(USER.id, { name: 'Ana Lima', timezone: 'Europe/Lisbon', email: 'new@example.test', currentPassword: RIGHT });
  });

  it('[api:profile-patch] validates each field in the route, without calling the core', async () => {
    const spy = vi.fn(updateProfile);
    const { app } = setup({ updateProfile: spy });

    for (const [body, path, code] of [
      [{ name: '   ' }, ['body', 'name'], 'too_small'],
      [{ name: 'x'.repeat(201) }, ['body', 'name'], 'too_big'],
      [{ email: 'no-at-sign', currentPassword: RIGHT }, ['body', 'email'], 'invalid_format'],
      [{ timezone: '+03:00' }, ['body', 'timezone'], 'custom'],
      [{ timezone: 'America/Not_Exist' }, ['body', 'timezone'], 'custom'],
      [{ name: 'Ana', currentPassword: '' }, ['body', 'currentPassword'], 'too_small'],
    ] as const) {
      const response = await patch(app, body);
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect((await errorOf(response)).details, JSON.stringify(body)).toEqual({ issues: [{ path, code }] });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it('[api:profile-patch] an empty body is empty_patch; a new email without the current password is current_password_required', async () => {
    const { app } = setup({ updateProfile });

    const empty = await patch(app, {});
    const noPassword = await patch(app, { email: 'new@example.test' });

    expect([empty.status, noPassword.status]).toEqual([422, 422]);
    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: [], code: 'empty_patch' }] });
    expect((await errorOf(noPassword)).details).toEqual({ issues: [{ path: ['currentPassword'], code: 'current_password_required' }] });
  });

  it('[api:profile-patch] an email from another account is email_taken', async () => {
    const { app } = setup({ updateProfile });

    const response = await patch(app, { email: TAKEN_EMAIL, currentPassword: RIGHT });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details).toEqual({ issues: [{ path: ['email'], code: 'email_taken' }] });
  });

  it('[api:profile-patch] the wrong current password counts toward the password-change limit; when locked, only the request with a password gets 429', async () => {
    const spy = vi.fn(updateProfile);
    const { app } = setup({ updateProfile: spy, changePassword });

    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await patch(app, { email: 'new@example.test', currentPassword: 'wrong' })).status);
    const blocked = await patch(app, { email: 'new@example.test', currentPassword: RIGHT });
    const nameOnly = await patch(app, { name: 'Ana' });
    const passwordRoute = await app.request('/auth/password', jsonInit({ currentPassword: RIGHT, newPassword: NEW }, BEARER));

    expect(statuses).toEqual([422, 422, 422, 422, 422]);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('300');
    expect(nameOnly.status).toBe(200);
    expect(passwordRoute.status).toBe(429);
    expect(spy).toHaveBeenCalledTimes(6);
  });
});

describe('[api:profile-locale] the language of the profile', () => {
  const patch = (app: ReturnType<typeof setup>['app'], body: unknown) =>
    app.request('/me', { method: 'PATCH', headers: { ...BEARER, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('[api:profile-locale] PATCH accepts the two languages and GET /me answers the one of the session', async () => {
    const spy = vi.fn(updateProfile);
    const { app } = setup({ updateProfile: spy });

    for (const locale of ['en', 'pt-BR']) {
      const response = await patch(app, { locale });
      expect(response.status).toBe(200);
      expect(MeResponse.parse(await response.json()).user.locale).toBe(locale);
      expect(spy).toHaveBeenLastCalledWith(USER.id, { locale });
    }
    for (const locale of ['en', 'pt-BR'] as const) {
      const { app: session } = setup({ authenticate: () => Promise.resolve({ ...USER, locale }) });
      const me = await session.request('/me', { headers: BEARER });
      expect(MeResponse.parse(await me.json()).user.locale).toBe(locale);
    }
  });

  it('[api:profile-locale] another language is the standard validation error, without calling the core', async () => {
    const spy = vi.fn(updateProfile);
    const { app } = setup({ updateProfile: spy });

    for (const locale of ['fr', 'pt', 'pt-br', '', null]) {
      const response = await patch(app, { locale });
      expect(response.status).toBe(422);
      const error = await errorOf(response);
      expect(error.code).toBe('validation');
      expect(JSON.stringify(error)).toContain('"locale"');
    }
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('[api:bootstrap-only-when-no-user] the first access', () => {
  const INPUT = { name: 'Ana Lima', email: 'ana@example.test', password: 'a-very-long-password', workspaceName: 'Home', timezone: 'Europe/Lisbon' };
  const created = (now: Date) => ({
    session: { token: TOKEN, expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000) },
    me: { user: { ...USER, timezone: 'Europe/Lisbon' }, workspaces: WORKSPACES },
  });
  const post = (app: ReturnType<typeof setup>['app'], body: unknown = INPUT, headers: Record<string, string> = { Origin: ORIGIN }) =>
    app.request('/auth/first-access', jsonInit(body, headers));

  it('[api:bootstrap-only-when-no-user] GET is public and says whether it is open', async () => {
    let open = true;
    const { app } = setup({ firstAccessOpen: () => Promise.resolve(open) });

    const before = await app.request('/auth/first-access');
    open = false;
    const after = await app.request('/auth/first-access');

    expect(FirstAccessStatus.parse(await before.json())).toEqual({ open: true });
    expect(FirstAccessStatus.parse(await after.json())).toEqual({ open: false });
  });

  it('[api:bootstrap-only-when-no-user] open: 201 with the MeResponse and the session cookie, like login', async () => {
    const spy = vi.fn<ApiCore['firstAccess']>((_input, now) => Promise.resolve(created(now)));
    const { app } = setup({ firstAccess: spy });

    const response = await post(app, { ...INPUT, email: ' Ana@Example.TEST ' });

    expect(response.status).toBe(201);
    expect(MeResponse.parse(await response.json()).user.timezone).toBe('Europe/Lisbon');
    const cookie = response.headers.getSetCookie()[0]?.split('; ') ?? [];
    expect(cookie[0]).toBe(`physalis_session=${TOKEN}`);
    expect(cookie).toEqual(expect.arrayContaining(['HttpOnly', 'SameSite=Lax', 'Path=/']));
    expect(spy).toHaveBeenCalledWith({ ...INPUT, email: 'ana@example.test', locale: 'en' }, START);
  });

  it('[api:bootstrap-only-when-no-user] closed: 404 without a cookie, and each refusal counts; the sixth attempt is 429 without calling the core', async () => {
    const spy = vi.fn<ApiCore['firstAccess']>(() => Promise.resolve(null));
    const { app, logs } = setup({ firstAccess: spy });

    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await post(app)).status);
    const blocked = await post(app);

    expect(statuses).toEqual([404, 404, 404, 404, 404]);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('300');
    expect(blocked.headers.getSetCookie()).toEqual([]);
    expect(await errorOf(blocked)).toMatchObject({ code: 'rate_limited', message: 'Too many first-access attempts. Try again later.' });
    expect(spy).toHaveBeenCalledTimes(5);
    expect(logs.parsed().filter((line) => JSON.stringify(line).includes('first access blocked'))).toEqual([
      expect.objectContaining({ msg: 'first access blocked for too many attempts' }),
    ]);
    expect(logs.text()).not.toContain('ana@example.test');
  });

  it('[api:bootstrap-only-when-no-user] the 404 says that first access has already been done', async () => {
    const { app } = setup({ firstAccess: () => Promise.resolve(null) });

    const response = await post(app);

    expect(response.status).toBe(404);
    expect(await errorOf(response)).toMatchObject({ code: 'not_found', message: 'First access was already done.' });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  it('[api:bootstrap-only-when-no-user] an Origin outside the list and a request with neither Origin nor Bearer return 403, without calling the core', async () => {
    const spy = vi.fn<ApiCore['firstAccess']>(() => Promise.resolve(null));
    const { app } = setup({ firstAccess: spy });

    const foreign = await post(app, INPUT, { Origin: 'https://other.example' });
    const bare = await post(app, INPUT, {});

    expect([foreign.status, bare.status]).toEqual([403, 403]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('[api:bootstrap-only-when-no-user] 422 does not count; success resets the count', async () => {
    let open = false;
    const { app } = setup({ firstAccess: (_input, now) => Promise.resolve(open ? created(now) : null) });
    for (let i = 0; i < 4; i += 1) await post(app);

    const invalid = [await post(app, { ...INPUT, password: 'short' }), await post(app, { ...INPUT, timezone: '+03:00' }), await post(app, {})];
    const fifth = await post(app);
    open = true;
    const blocked = await post(app);

    expect(invalid.map((response) => response.status)).toEqual([422, 422, 422]);
    expect(fifth.status).toBe(404);
    expect(blocked.status).toBe(429);
  });

  it('[api:bootstrap-only-when-no-user] after a success, the count starts over', async () => {
    let open = false;
    const { app } = setup({ firstAccess: (_input, now) => Promise.resolve(open ? created(now) : null) });
    for (let i = 0; i < 4; i += 1) await post(app);
    open = true;
    expect((await post(app)).status).toBe(201);
    open = false;

    for (let i = 0; i < 4; i += 1) expect((await post(app)).status).toBe(404);
    expect((await post(app)).status).toBe(404);
    expect((await post(app)).status).toBe(429);
  });

  it('[api:bootstrap-only-when-no-user] a core validation error (a race with an email already in use) is 422 and does not count', async () => {
    const { app } = setup({ firstAccess: () => Promise.reject(new DomainFailure(validation([{ path: ['email'], code: 'email_taken' }]))) });
    for (let i = 0; i < 6; i += 1) expect((await post(app)).status).toBe(422);
  });
});
