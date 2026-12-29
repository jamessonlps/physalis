import { ErrorResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { BEARER, ORIGIN, TOKEN, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const LOGIN = { email: 'dev@physalis.local', password: 'any' };

function loginProbe(headers: Record<string, string>) {
  const probe = createTestApp({ core: { login: () => Promise.resolve(null) } });
  return { ...probe, send: () => probe.app.request('/auth/login', jsonInit(LOGIN, headers)) };
}

describe('[api:origin] Origin check', () => {
  it('[api:origin] a state-changing request with an allowed Origin passes', async () => {
    const { send } = loginProbe({ Origin: ORIGIN });

    expect((await send()).status).toBe(401);
  });

  it.each(['http://evil.example', 'http://localhost:5173.evil.example', 'http://localhost:5174', 'https://localhost:5173', 'http://localhost:5173/', 'null'])(
    '[api:origin] Origin %s outside the list gets 403 and the core is not even called',
    async (origin) => {
      const { app } = createTestApp();

      const response = await app.request('/auth/login', jsonInit(LOGIN, { Origin: origin }));

      expect(response.status).toBe(403);
      expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'forbidden', message: 'Origin not allowed.' });
    },
  );

  it('[api:origin] no Origin and no Bearer (cookie, or nothing) gets 403', async () => {
    const { app } = createTestApp();

    const noCredential = await app.request('/auth/login', jsonInit(LOGIN));
    const cookie = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}` } });

    expect(noCredential.status).toBe(403);
    expect(cookie.status).toBe(403);
  });

  it('[api:origin] with Bearer and no Origin it passes (CLI and tests)', async () => {
    const { app } = createTestApp({ core: { logout: () => Promise.resolve() } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: BEARER });

    expect(response.status).toBe(204);
  });

  it('[api:origin] with Bearer, an Origin outside the list is still blocked', async () => {
    const { app } = createTestApp();

    const response = await app.request('/auth/logout', { method: 'POST', headers: { ...BEARER, Origin: 'http://evil.example' } });

    expect(response.status).toBe(403);
  });

  it('[api:origin] with a cookie and an allowed Origin, the write passes', async () => {
    const { app } = createTestApp({ core: { logout: () => Promise.resolve() } });

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN } });

    expect(response.status).toBe(204);
  });

  it('[api:origin] Authorization with another scheme is not valid as Bearer', async () => {
    const { app } = createTestApp();

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Authorization: `Basic ${TOKEN}` } });

    expect(response.status).toBe(403);
  });

  it('[api:origin] reads are not checked: GET with no Origin works', async () => {
    const { app } = createTestApp();

    const response = await app.request('/me', { headers: BEARER });

    expect(response.status).toBe(200);
  });

  it.each([ORIGIN, 'http://evil.example'])(
    '[api:no-cors] the preflight and the response of an origin (%s) carry no Access-Control-* header',
    async (origin) => {
      const { app } = createTestApp();

      const preflight = await app.request('/workspaces/x/tasks', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,idempotency-key' },
      });
      const response = await app.request('/health', { headers: { Origin: origin } });

      for (const received of [preflight, response]) {
        const cors = [...received.headers.keys()].filter((name) => name.toLowerCase().startsWith('access-control-'));
        expect(cors).toEqual([]);
      }
      expect(preflight.status).not.toBe(204);
      expect(response.status).toBe(200);
      expect(response.headers.get('X-Trace-Id')).toMatch(/^[0-9a-f]{32}$/);
    },
  );

  it('[api:no-cors] a write from an origin outside the list is still refused with 403, and one from the list passes', async () => {
    const { app } = createTestApp({ core: { login: () => Promise.resolve(null) } });

    const stranger = await app.request('/auth/login', jsonInit(LOGIN, { Origin: 'http://evil.example' }));
    const allowed = await app.request('/auth/login', jsonInit(LOGIN, { Origin: ORIGIN }));

    expect(stranger.status).toBe(403);
    expect(allowed.status).toBe(401);
  });
});
