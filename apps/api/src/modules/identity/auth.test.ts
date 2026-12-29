import { ActorId, ErrorResponse, MeResponse, type WorkspaceSummary } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, OTHER_WORKSPACE_ID, TOKEN, USER, WORKSPACES, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const OTHER_ACTOR_ID = ActorId.parse('019a0000-0000-7000-8000-000000002002');

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const CREDENTIALS = { email: 'dev@physalis.local', password: 'fake-password' };

const login: Core['login'] = (_input, now) =>
  Promise.resolve({
    session: { token: TOKEN, expiresAt: new Date(now.getTime() + THIRTY_DAYS_MS) },
    me: { user: USER, workspaces: WORKSPACES },
  });

describe('authentication: login, session, /me and logout', () => {
  it('login returns the user and the workspaces, and the token only in the cookie', async () => {
    const { app } = createTestApp({ core: { login } });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(MeResponse.parse(JSON.parse(text))).toEqual({ user: USER, workspaces: WORKSPACES });
    expect(text).not.toContain(TOKEN);
  });

  it('the physalis_session cookie is HttpOnly, SameSite=Lax, Path=/, valid for 30 days, and without Secure on localhost', async () => {
    let loginNow: Date | undefined;
    const { app } = createTestApp({
      core: {
        login: (input, now) => {
          loginNow = now;
          return login(input, now);
        },
      },
    });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    const [cookie, ...others] = response.headers.getSetCookie();
    expect(others).toEqual([]);
    const attributes = (cookie ?? '').split('; ');
    expect(attributes[0]).toBe(`physalis_session=${TOKEN}`);
    expect(attributes).toEqual(expect.arrayContaining(['Max-Age=2592000', 'Path=/', 'HttpOnly', 'SameSite=Lax']));
    expect(attributes).not.toContain('Secure');
    const expires = attributes.find((attribute) => attribute.startsWith('Expires='));
    expect(loginNow).toBeDefined();
    expect(expires).toBe(`Expires=${new Date((loginNow?.getTime() ?? 0) + THIRTY_DAYS_MS).toUTCString()}`);
  });

  it('with COOKIE_SECURE on, the cookie carries Secure', async () => {
    const { app } = createTestApp({ core: { login }, config: { secureCookies: true } });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    expect(response.headers.getSetCookie()[0]?.split('; ')).toContain('Secure');
  });

  it('the core receives the normalized email and the injected clock’s time', async () => {
    const spy = vi.fn<Core['login']>(login);
    const { app } = createTestApp({ core: { login: spy } });

    await app.request('/auth/login', jsonInit({ email: '  Dev@Physalis.LOCAL ', password: 'fake-password' }, { Origin: ORIGIN }));

    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0]?.[0]).toEqual({ email: 'dev@physalis.local', password: 'fake-password' });
    expect(spy.mock.calls[0]?.[1]).toEqual(new Date('2026-11-06T12:00:00.005Z'));
  });

  it('wrong credentials return 401 with the same message, without a cookie', async () => {
    const { app } = createTestApp({ core: { login: () => Promise.resolve(null) } });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'unauthenticated', message: 'Wrong email or password.' });
  });

  it('GET /me with the token in Bearer, or in the cookie, returns the user and the workspaces', async () => {
    const { app } = createTestApp();

    const bearer = await app.request('/me', { headers: BEARER });
    const cookie = await app.request('/me', { headers: { Cookie: `physalis_session=${TOKEN}` } });

    for (const response of [bearer, cookie]) {
      expect(response.status).toBe(200);
      expect(MeResponse.parse(await response.json())).toEqual({ user: USER, workspaces: WORKSPACES });
    }
  });

  it.each([
    ['without credentials', {}],
    ['with an unknown Bearer token', { Authorization: `Bearer ${'X'.repeat(43)}` }],
    ['with an unknown cookie', { Cookie: `physalis_session=${'X'.repeat(43)}` }],
    ['with an empty Bearer', { Authorization: 'Bearer ' }],
    ['with an Authorization of another scheme, even with a valid cookie', { Authorization: `Basic ${TOKEN}`, Cookie: `physalis_session=${TOKEN}` }],
    ['with an invalid Bearer, even with a valid cookie', { Authorization: `Bearer ${'X'.repeat(43)}`, Cookie: `physalis_session=${TOKEN}` }],
  ])('GET /me %s returns 401', async (_name, headers) => {
    const { app } = createTestApp();

    const response = await app.request('/me', { headers });

    expect(response.status).toBe(401);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'unauthenticated', message: 'Sign in to continue.' });
  });

  it('the session is checked on each request using the injected clock’s time', async () => {
    const authenticate = vi.fn<Core['authenticate']>(() => Promise.resolve(USER));
    const { app } = createTestApp({ core: { authenticate } });

    await app.request('/me', { headers: BEARER });

    expect(authenticate).toHaveBeenCalledWith(TOKEN, new Date('2026-11-06T12:00:00.005Z'));
  });

  it('logout revokes the token used and removes the cookie, with 204 and no body', async () => {
    const logout = vi.fn<Core['logout']>(() => Promise.resolve());
    const { app } = createTestApp({ core: { logout } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN } });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(logout).toHaveBeenCalledWith(TOKEN, expect.any(Date));
    const cookie = response.headers.getSetCookie()[0] ?? '';
    expect(cookie).toContain('physalis_session=;');
    expect(cookie).toContain('Max-Age=0');
    expect(cookie).toContain('Path=/');
  });

  it('logout without a valid session returns 401 and revokes nothing', async () => {
    const logout = vi.fn<Core['logout']>(() => Promise.resolve());
    const { app } = createTestApp({ core: { logout } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${'X'.repeat(43)}` } });

    expect(response.status).toBe(401);
    expect(logout).not.toHaveBeenCalled();
  });

  it('logout with COOKIE_SECURE removes the cookie, also with Secure', async () => {
    const { app } = createTestApp({ core: { logout: () => Promise.resolve() }, config: { secureCookies: true } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: BEARER });

    expect(response.headers.getSetCookie()[0]?.split('; ')).toContain('Secure');
  });

  it('if the core fails to check the session, the request returns 500 in the single format, not 401', async () => {
    const { app } = createTestApp({ core: { authenticate: () => Promise.reject(new Error('database down')) } });

    const response = await app.request('/me', { headers: BEARER });

    expect(response.status).toBe(500);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('internal');
  });

  it('GET /health is public and responds ok', async () => {
    const { app } = createTestApp();

    const response = await app.request('/health');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});

describe('[api:me-with-actor] the person’s actor in each workspace of /me and login', () => {
  const ACTOR = { id: ACTOR_ID, name: 'Dev' };
  const WITHOUT_ACTOR: WorkspaceSummary[] = [{ id: WORKSPACE_ID, name: 'Aurora Studio', role: 'owner', actor: null }, { id: OTHER_WORKSPACE_ID, name: 'Breeze Cooperative', role: 'owner', actor: { id: OTHER_ACTOR_ID, name: 'Dev (Breeze)' } }];

  it('[api:me-with-actor] GET /me carries, in each workspace, the person’s actor with id and name', async () => {
    const { app } = createTestApp();

    const response = await app.request('/me', { headers: BEARER });

    expect(response.status).toBe(200);
    expect(MeResponse.parse(await response.json()).workspaces).toEqual([{ id: WORKSPACE_ID, name: 'Aurora Studio', role: 'owner', actor: ACTOR }]);
  });

  it('[api:me-with-actor] the login response carries the same actor per workspace', async () => {
    const { app } = createTestApp({ core: { login } });

    const response = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    expect(MeResponse.parse(await response.json()).workspaces.map((workspace) => workspace.actor)).toEqual([ACTOR]);
  });

  it('[api:me-with-actor] a workspace without the person’s actor comes out with actor null, and the other keeps its own, in /me and in login', async () => {
    const listWorkspaces: Core['listWorkspaces'] = () => Promise.resolve(WITHOUT_ACTOR);
    const withoutActorLogin: Core['login'] = (_input, now) =>
      Promise.resolve({ session: { token: TOKEN, expiresAt: new Date(now.getTime() + THIRTY_DAYS_MS) }, me: { user: USER, workspaces: WITHOUT_ACTOR } });
    const { app } = createTestApp({ core: { listWorkspaces, login: withoutActorLogin } });

    const me = await app.request('/me', { headers: BEARER });
    const signedIn = await app.request('/auth/login', jsonInit(CREDENTIALS, { Origin: ORIGIN }));

    for (const response of [me, signedIn]) {
      const body: unknown = await response.json();
      expect(MeResponse.parse(body).workspaces.map((workspace) => workspace.actor)).toEqual([null, { id: OTHER_ACTOR_ID, name: 'Dev (Breeze)' }]);
      expect(JSON.stringify(body)).toContain('"actor":null');
    }
  });
});
