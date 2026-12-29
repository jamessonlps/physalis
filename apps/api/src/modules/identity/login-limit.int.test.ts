import { ErrorResponse, LoginResponse } from '@physalis/contracts';
import { createCore, openCore } from '@physalis/core';
import { authSessionRows, openTestDb, TEST_USER_PASSWORD, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createContractApp, JSON_HEADERS, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';

const DEV_EMAIL = 'dev@physalis.local';
const START = new Date('2026-11-09T12:00:00.000Z');
const clock = movableClock(START);

let testDb: TestDb;
let app: ContractApp;
const verifiedLogins = vi.fn<(email: string) => void>();

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  app = createContractApp(
    {
      ...core,
      login: (input, now) => {
        verifiedLogins(input.email);
        return core.login(input, now);
      },
    },
    clock,
  );
});

afterAll(async () => {
  await testDb.dispose();
});

const advance = (ms: number) => {
  clock.set(new Date(clock.now().getTime() + ms));
};

async function login(email: string, password: string): Promise<Response> {
  return await app.request('/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password }) });
}

describe('[api:real-login-blocked] the login lockout against real Postgres', () => {
  it('[api:real-login-blocked] five wrong passwords return 401, the sixth attempt returns 429 with Retry-After, and the right password is refused during the lockout without being checked', async () => {
    clock.set(START);
    verifiedLogins.mockClear();
    const sessionsBefore = await authSessionRows(testDb.db);

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) statuses.push((await login(DEV_EMAIL, `wrong-password-${String(attempt)}`)).status);
    const blocked = await login(DEV_EMAIL, TEST_USER_PASSWORD);

    expect(statuses).toEqual([401, 401, 401, 401, 401]);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBe('300');
    expect(blocked.headers.getSetCookie()).toEqual([]);
    expect(ErrorResponse.parse(await blocked.json()).error.code).toBe('rate_limited');
    expect(verifiedLogins).toHaveBeenCalledTimes(5);
    expect(await authSessionRows(testDb.db)).toEqual(sessionsBefore);
  });

  it('[api:real-login-blocked] Retry-After counts down with the injected clock, and after five minutes the right password gets in, with a new session', async () => {
    advance(299_000);
    const almost = await login(DEV_EMAIL, TEST_USER_PASSWORD);
    expect(almost.status).toBe(429);
    expect(almost.headers.get('Retry-After')).toBe('1');

    advance(1_000);
    const sessionsBefore = (await authSessionRows(testDb.db)).length;
    const released = await login(DEV_EMAIL, TEST_USER_PASSWORD);

    expect(released.status).toBe(200);
    expect(LoginResponse.parse(await released.json()).user.email).toBe(DEV_EMAIL);
    expect(released.headers.getSetCookie()[0]).toContain('physalis_session=');
    expect(await authSessionRows(testDb.db)).toHaveLength(sessionsBefore + 1);
  });

  it('[api:real-login-blocked] the correct login reset the count: four more wrong passwords do not lock out, and the fifth locks out again', async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) expect((await login(DEV_EMAIL, 'wrong')).status).toBe(401);
    expect((await login(DEV_EMAIL, TEST_USER_PASSWORD)).status).toBe(200);
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await login(DEV_EMAIL, 'wrong')).status).toBe(401);

    expect((await login(DEV_EMAIL, TEST_USER_PASSWORD)).status).toBe(429);
  });

  it('[api:real-login-blocked] an email that does not exist locks out the same way, with the same 429 response, and the other email is not affected', async () => {
    advance(300_000);
    for (let attempt = 0; attempt < 5; attempt += 1) expect((await login('nobody@physalis.local', 'any')).status).toBe(401);

    const unknown = await login('nobody@physalis.local', TEST_USER_PASSWORD);
    const known = await login(DEV_EMAIL, TEST_USER_PASSWORD);

    expect(unknown.status).toBe(429);
    expect(unknown.headers.get('Retry-After')).toBe('300');
    expect(known.status).toBe(200);
    expect(ErrorResponse.parse(await unknown.json()).error).toMatchObject({ code: 'rate_limited', message: 'Too many sign-in attempts. Try again later.' });
  });
});

describe('[api:limit-survives-restart] the login lockout is kept in the database', () => {
  it('[api:limit-survives-restart] two API instances on the same database share the lockout, and a new instance still sees it', async () => {
    const email = `restart-${crypto.randomUUID()}@physalis.local`;
    const start = new Date('2026-11-12T12:00:00.000Z');
    const shared = movableClock(start);
    const first = openCore(testDb.connectionString, { max: 2 });
    const second = openCore(testDb.connectionString, { max: 2 });
    const attempt = (target: ContractApp, password: string) =>
      target.request('/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password }) });
    try {
      const appA = createContractApp(first.core, shared);
      const appB = createContractApp(second.core, shared);
      const statuses: number[] = [];
      for (const target of [appA, appB, appA, appB, appA]) statuses.push((await attempt(target, 'wrong')).status);
      expect(statuses).toEqual([401, 401, 401, 401, 401]);
      const onB = await attempt(appB, 'wrong');
      expect(onB.status).toBe(429);
      expect(onB.headers.get('Retry-After')).toBe('300');
    } finally {
      await first.close();
      await second.close();
    }

    shared.set(new Date(start.getTime() + 60_000));
    const restarted = openCore(testDb.connectionString, { max: 2 });
    try {
      const after = await attempt(createContractApp(restarted.core, shared), 'wrong');
      expect(after.status).toBe(429);
      expect(after.headers.get('Retry-After')).toBe('240');
    } finally {
      await restarted.close();
    }
  });
});
