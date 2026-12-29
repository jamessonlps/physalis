import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, type TestDb } from '@physalis/testing';
import { startFakeOidc, type FakeOidc } from '@physalis/testing/oidc';
import { randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { memoryLogger, movableClock, TEST_AI } from '../../../test-kit/fake-core.ts';
import { createApp } from '../../app.ts';
import { readEnv } from '../../platform/env.ts';
import { OIDC_COOKIE } from './google-oidc.ts';
import { listen, type RunningServer } from '../../platform/server.ts';

const random = (prefix: string) => `${prefix}${randomBytes(12).toString('base64url')}`;
const CLIENT_ID = random('client-');
const CLIENT_SECRET = random('secret-');
const ORIGIN_HTTP = 'http://127.0.0.1:5173';
const EMAIL = `${random('attack-').toLowerCase()}@example.test`;
const SUB = random('sub-');
const MINUTE_MS = 60_000;

const clock = movableClock(new Date());
let testDb: TestDb;
let core: ApiCore;
let fake: FakeOidc;
let server: RunningServer;

function configFor(origin: string) {
  return readEnv({
    DATABASE_URL: testDb.connectionString,
    ALLOWED_ORIGINS: origin,
    AI_PROVIDER: 'fake',
    GOOGLE_CLIENT_ID: CLIENT_ID,
    GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    GOOGLE_ISSUER: fake.issuer,
  }).config;
}

function appFor(origin: string) {
  return createApp({ core, ai: TEST_AI, clock, config: configFor(origin), logger: memoryLogger().logger });
}

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await core.createAccount({ email: EMAIL, displayName: 'Person attacked', workspaceName: 'Home attacked', password: random('Password-') });
  fake = await startFakeOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: `${ORIGIN_HTTP}/api/auth/google/callback` });
  fake.setProfile({ sub: SUB, email: EMAIL, email_verified: true });
  server = await listen(appFor(ORIGIN_HTTP), { port: 0, host: '127.0.0.1' });
});

afterEach(() => {
  fake.setDefect(null);
  clock.set(new Date());
});

afterAll(async () => {
  await server.close();
  await fake.close();
  await testDb.dispose();
});

const url = (path: string) => `http://127.0.0.1:${String(server.port)}${path}`;

async function begin() {
  const start = await fetch(url('/auth/google/start'), { redirect: 'manual' });
  expect(start.status).toBe(302);
  const header = start.headers.getSetCookie().find((line) => line.startsWith(`${OIDC_COOKIE}=`)) ?? '';
  const cookie = header.split(';')[0] ?? '';
  const authorize = await fetch(start.headers.get('location') ?? '', { redirect: 'manual' });
  const back = new URL(authorize.headers.get('location') ?? '');
  return { header, cookie, code: back.searchParams.get('code') ?? '', state: back.searchParams.get('state') ?? '' };
}

const CountRow = z.object({ count: z.coerce.number() });
const sessions = async () => CountRow.parse((await testDb.pool.query('select count(*) as count from auth_sessions')).rows[0]).count;

function callback(query: Record<string, string>, cookie: string | null) {
  return fetch(url(`/auth/google/callback?${new URLSearchParams(query).toString()}`), { redirect: 'manual', headers: cookie === null ? {} : { Cookie: cookie } });
}

async function expectRefused(response: Response, code: string, before: number) {
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(`/sign-in?google=${code}`);
  const cookies = response.headers.getSetCookie();
  expect(cookies.some((line) => line.startsWith('physalis_session='))).toBe(false);
  const flow = cookies.find((line) => line.startsWith(`${OIDC_COOKIE}=`)) ?? '';
  expect(flow).toMatch(new RegExp(`^${OIDC_COOKIE}=;`));
  expect(flow).toMatch(/Max-Age=0/);
  expect(flow).toMatch(/Path=\/api\/auth\/google(;|$)/);
  expect(await sessions()).toBe(before);
}

describe('[api:oidc-attacks] each attack on the Google flow ends at /sign-in, without a session', () => {
  it('[api:oidc-attacks] state from another flow, cookie from another flow, and code from another code_verifier', async () => {
    const [first, second] = [await begin(), await begin()];
    const before = await sessions();

    await expectRefused(await callback({ code: first.code, state: second.state }, first.cookie), 'invalid_state', before);
    await expectRefused(await callback({ code: first.code, state: first.state }, second.cookie), 'invalid_state', before);
    await expectRefused(await callback({ code: first.code, state: second.state }, second.cookie), 'invalid_token', before);
    await expectRefused(await callback({ code: first.code, state: first.state }, null), 'invalid_state', before);
  });

  it('[api:oidc-attacks] a repeated return does not open a second session', async () => {
    const flow = await begin();
    const before = await sessions();
    const first = await callback({ code: flow.code, state: flow.state }, flow.cookie);
    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('/');
    expect(await sessions()).toBe(before + 1);

    await expectRefused(await callback({ code: flow.code, state: flow.state }, flow.cookie), 'invalid_state', before + 1);
  });

  it('[api:oidc-attacks] a swapped nonce, wrong iss and aud, and an expired id_token are invalid_token', async () => {
    for (const defect of ['nonce', 'iss', 'aud', 'expired'] as const) {
      fake.setDefect(defect);
      const flow = await begin();
      const before = await sessions();
      await expectRefused(await callback({ code: flow.code, state: flow.state }, flow.cookie), 'invalid_token', before);
    }
  });

  it('[api:oidc-attacks] a tampered or expired cookie is invalid_state', async () => {
    const flow = await begin();
    const before = await sessions();
    const [body = '', seal = ''] = flow.cookie.slice(OIDC_COOKIE.length + 1).split('.');
    const decoded = z.record(z.string(), z.unknown()).parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
    const forged = Buffer.from(JSON.stringify({ ...decoded, expiresAt: Date.now() + 60 * MINUTE_MS })).toString('base64url');
    const flipped = `${seal.slice(0, 10)}${seal[10] === 'A' ? 'B' : 'A'}${seal.slice(11)}`;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const padding = `${seal.slice(0, -1)}${alphabet.charAt(alphabet.indexOf(seal.slice(-1)) ^ 1)}`;
    expect(Buffer.from(padding, 'base64url')).toEqual(Buffer.from(seal, 'base64url'));
    for (const cookie of [`${OIDC_COOKIE}=${forged}.${seal}`, `${OIDC_COOKIE}=${body}.${flipped}`, `${OIDC_COOKIE}=${body}.${padding}`, `${OIDC_COOKIE}=${body}`, `${OIDC_COOKIE}=garbage`]) {
      await expectRefused(await callback({ code: flow.code, state: flow.state }, cookie), 'invalid_state', before);
    }

    const late = await begin();
    clock.set(new Date(Date.now() + 11 * MINUTE_MS));
    await expectRefused(await callback({ code: late.code, state: late.state }, late.cookie), 'invalid_state', before);
  });

  it('[api:oidc-attacks] extra redirect parameters in the query never change the destination', async () => {
    const extras = { redirect: 'https://malicious.example/', next: '//malicious.example', returnTo: '/admin', redirect_uri: 'https://malicious.example/cb', continue: 'javascript:alert(1)' };
    const flow = await begin();
    const before = await sessions();
    await expectRefused(await callback({ code: flow.code, state: 'other-state', ...extras }, flow.cookie), 'invalid_state', before);
    await expectRefused(await callback({ error: 'access_denied', state: flow.state, ...extras }, flow.cookie), 'cancelled', before);

    const good = await begin();
    const success = await callback({ code: good.code, state: good.state, ...extras }, good.cookie);
    expect(success.status).toBe(302);
    expect(success.headers.get('location')).toBe('/');
  });

  it('[api:oidc-attacks] the flow cookie is HttpOnly, SameSite=Lax, Path=/api/auth/google, 10 minutes, and Secure only with the first https origin', async () => {
    const { header } = await begin();
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\/api\/auth\/google(;|$)/);
    expect(header).toMatch(/Max-Age=600(;|$)/);
    expect(header).not.toMatch(/Secure/);

    const startOf = async (origins: string) => {
      const response = await appFor(origins).request('/auth/google/start');
      expect(response.status).toBe(302);
      return response.headers.getSetCookie().find((line) => line.startsWith(`${OIDC_COOKIE}=`)) ?? '';
    };
    expect(await startOf('https://physalis.example')).toMatch(/; Secure/);
    expect(await startOf('https://physalis.example,http://127.0.0.1:5173')).toMatch(/; Secure/);
    expect(await startOf('http://127.0.0.1:5173,https://physalis.example')).not.toMatch(/Secure/);
  });
});
