import { ErrorResponse, LoginResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { authSessionRows, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type TestDb } from '@physalis/testing';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, JSON_HEADERS, loginOverHttp, sessionTokenOf, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';

const DEV_EMAIL = 'dev@physalis.local';
const START = new Date('2026-11-06T12:00:00.000Z');
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const clock = movableClock(START);

let testDb: TestDb;
let app: ContractApp;

beforeAll(async () => {
  testDb = await openTestDb();
  app = createContractApp(createCore(testDb.db), clock);
});

afterAll(async () => {
  await testDb.dispose();
});

async function login(body: unknown): Promise<Response> {
  return await app.request('/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify(body) });
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('[api:login] login with email and password', () => {
  it('[api:login] returns the user and both workspaces, sets the cookie, and stores only the token’s sha256', async () => {
    clock.set(START);
    const before = (await authSessionRows(testDb.db)).length;

    const response = await login({ email: DEV_EMAIL, password: TEST_USER_PASSWORD });

    expect(response.status).toBe(200);
    const body = LoginResponse.parse(await response.json());
    expect(body.user.email).toBe(DEV_EMAIL);
    expect(body.workspaces.map((workspace) => workspace.name)).toEqual(['Aurora Studio', 'Breeze Cooperative']);
    const token = sessionTokenOf(response);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const attributes = (response.headers.getSetCookie()[0] ?? '').split('; ');
    expect(attributes).toEqual(expect.arrayContaining(['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=2592000']));
    const rows = await authSessionRows(testDb.db);
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ tokenHash: sha256(token), revokedAt: null });
    expect(rows.at(-1)?.expiresAt).toEqual(new Date(START.getTime() + THIRTY_DAYS_MS));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('[api:login] the login cookie opens the protected routes, and the Bearer with the same token does too', async () => {
    const token = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);

    const withCookie = await app.request('/me', { headers: { Cookie: `physalis_session=${token}` } });
    const withBearer = await app.request('/me', { headers: bearer(token) });

    for (const response of [withCookie, withBearer]) {
      expect(response.status).toBe(200);
      expect(LoginResponse.parse(await response.json()).user.email).toBe(DEV_EMAIL);
    }
  });

  it('[api:login] the email works regardless of letter case', async () => {
    const response = await login({ email: ' DEV@Physalis.local ', password: TEST_USER_PASSWORD });

    expect(response.status).toBe(200);
  });
});

describe('[api:login-invalid] login with wrong credentials', () => {
  it('[api:login-invalid] a wrong password and an unknown email return the same 401, in the same format, without a cookie or a new session', async () => {
    const before = await authSessionRows(testDb.db);

    const wrongPassword = await login({ email: DEV_EMAIL, password: 'wrong-password' });
    const unknownEmail = await login({ email: 'nobody@physalis.local', password: TEST_USER_PASSWORD });

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    const [first, second] = [ErrorResponse.parse(await wrongPassword.json()), ErrorResponse.parse(await unknownEmail.json())];
    expect({ ...first.error, traceId: '' }).toEqual({ ...second.error, traceId: '' });
    expect(first.error).toMatchObject({ code: 'unauthenticated', message: 'Wrong email or password.' });
    expect(wrongPassword.headers.getSetCookie()).toEqual([]);
    expect(unknownEmail.headers.getSetCookie()).toEqual([]);
    expect(await authSessionRows(testDb.db)).toEqual(before);
  });

  it('[api:login-invalid] a body without a password or with a malformed email returns 422, not 401', async () => {
    const response = await login({ email: 'not-an-email' });

    expect(response.status).toBe(422);
  });
});

describe('[api:no-session] protected routes without a valid session', () => {
  it('[api:no-session] each protected route responds 401 in the single format without a cookie, and /health stays public', async () => {
    const seed = await seedIds();
    const unknownToken = 'X'.repeat(43);
    interface Call {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    }
    const calls: Call[] = [
      { url: '/me' },
      { url: `/workspaces/${seed.workspaceId}/tasks/TASK-1` },
      { url: `/workspaces/${seed.workspaceId}/search/tasks?q=report` },
      {
        url: `/workspaces/${seed.workspaceId}/tasks`,
        method: 'POST',
        headers: { ...JSON_HEADERS, Origin: ORIGIN, 'Idempotency-Key': 'k' },
        body: JSON.stringify({ listId: seed.listId, title: 'x' }),
      },
      { url: '/auth/logout', method: 'POST', headers: { Origin: ORIGIN } },
    ];

    for (const { url, ...init } of calls) {
      for (const credential of [{}, bearer(unknownToken), { Cookie: `physalis_session=${unknownToken}` }]) {
        const response = await app.request(url, { ...init, headers: { ...init.headers, ...credential } });
        expect(response.status, `${url} ${JSON.stringify(credential)}`).toBe(401);
        expect(ErrorResponse.parse(await response.json()).error.code).toBe('unauthenticated');
      }
    }
    expect((await app.request('/health')).status).toBe(200);
  });

  async function seedIds() {
    const [workspace] = (await seedSynthetic(testDb)).workspaces;
    return { workspaceId: workspace.id, listId: workspace.lists[0]?.id ?? '' };
  }
});

describe('[api:session-expired] session validity (injected clock)', () => {
  it('[api:session-expired] the session lasts 30 days: in the last millisecond it still gets in, and at the moment of expiry it returns 401', async () => {
    clock.set(START);
    const token = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);

    clock.set(new Date(START.getTime() + THIRTY_DAYS_MS - 1));
    const lastMoment = await app.request('/me', { headers: bearer(token) });
    clock.set(new Date(START.getTime() + THIRTY_DAYS_MS));
    const expired = await app.request('/me', { headers: bearer(token) });
    clock.set(START);

    expect(lastMoment.status).toBe(200);
    expect(expired.status).toBe(401);
    expect(ErrorResponse.parse(await expired.json()).error.code).toBe('unauthenticated');
  });

  it('[api:session-expired] the login cookie reports its validity using the injected clock', async () => {
    clock.set(new Date('2027-01-01T00:00:00.000Z'));

    const response = await login({ email: DEV_EMAIL, password: TEST_USER_PASSWORD });
    clock.set(START);

    const expires = (response.headers.getSetCookie()[0] ?? '').split('; ').find((attribute) => attribute.startsWith('Expires='));
    expect(new Date(expires?.slice('Expires='.length) ?? '').toISOString()).toBe('2027-01-31T00:00:00.000Z');
  });
});

describe('[api:logout] end the session', () => {
  it('[api:logout] 204, cookie removed, session revoked in the database, and the same token now returns 401', async () => {
    clock.set(START);
    const token = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);
    const other = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);
    clock.set(new Date(START.getTime() + 1000));

    const response = await app.request('/auth/logout', { method: 'POST', headers: { Origin: ORIGIN, Cookie: `physalis_session=${token}` } });
    clock.set(START);

    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect((await app.request('/me', { headers: bearer(token) })).status).toBe(401);
    expect((await app.request('/me', { headers: bearer(other) })).status).toBe(200);
    const revoked = (await authSessionRows(testDb.db)).find((row) => row.tokenHash === sha256(token));
    expect(revoked?.revokedAt).toEqual(new Date(START.getTime() + 1000));
  });

  it('[api:logout] repeating the logout with the same token returns 401, because the session is no longer valid', async () => {
    const token = await loginOverHttp(app, DEV_EMAIL, TEST_USER_PASSWORD);
    const logout = () => app.request('/auth/logout', { method: 'POST', headers: bearer(token) });

    expect((await logout()).status).toBe(204);
    expect((await logout()).status).toBe(401);
  });
});
