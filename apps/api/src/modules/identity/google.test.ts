import { type IdentityLoginInput } from '@physalis/contracts';
import type { ApiCore, IdentityLoginResult } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { startFakeOidc, type FakeOidc, type FakeOidcDefect } from '@physalis/testing/oidc';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestApp, movableClock, TOKEN, USER, WORKSPACES } from '../../../test-kit/fake-core.ts';
import type { GoogleConfig } from '../../platform/deps.ts';
import { fetchProvider, OIDC_COOKIE, PROVIDER_RESPONSE_LIMIT_BYTES, readLimited } from './google-oidc.ts';
import { isProviderUrl } from '../../platform/provider-url.ts';

const CLIENT_ID = `client-${randomBytes(6).toString('hex')}`;
const CLIENT_SECRET = `secret-${randomBytes(16).toString('hex')}`;
const REDIRECT_URI = 'http://localhost:5173/api/auth/google/callback';
const SUB = `sub-${randomBytes(6).toString('hex')}`;
const EMAIL = 'dev@physalis.local';

let fake: FakeOidc;
let google: GoogleConfig;

beforeAll(async () => {
  fake = await startFakeOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI });
  google = { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, issuer: fake.issuer, redirectUri: REDIRECT_URI, secureCookie: false };
});

afterAll(async () => {
  await fake.close();
});

beforeEach(() => {
  fake.setDefect(null);
  fake.setProfile({ sub: SUB, email: EMAIL, email_verified: true });
  fake.resetCalls();
});

const ok = (now: Date): IdentityLoginResult => ({
  kind: 'ok',
  session: { token: TOKEN, expiresAt: new Date(now.getTime() + 30 * 24 * 3600 * 1000) },
  me: { user: USER, workspaces: WORKSPACES },
});

function googleApp(options: { config?: Partial<GoogleConfig>; login?: ApiCore['loginWithIdentity'] } = {}) {
  const clock = movableClock(new Date());
  const login = vi.fn(options.login ?? ((_input: IdentityLoginInput, now: Date) => Promise.resolve(ok(now))));
  const test = createTestApp({ core: { loginWithIdentity: login }, config: { google: { ...google, ...options.config } }, clock });
  return { ...test, clock, login };
}
type GoogleApp = ReturnType<typeof googleApp>;

const FlowCookie = z.object({ state: z.string(), nonce: z.string(), verifier: z.string(), expiresAt: z.number() });

function flowCookieOf(response: Response): { header: string; value: string } {
  const header = response.headers.getSetCookie().find((line) => line.startsWith(`${OIDC_COOKIE}=`));
  if (header === undefined) throw new Error('the response does not set the flow cookie');
  return { header, value: header.slice(OIDC_COOKIE.length + 1).split(';')[0] ?? '' };
}

function flowOf(cookie: string) {
  return FlowCookie.parse(JSON.parse(Buffer.from(cookie.split('.')[0] ?? '', 'base64url').toString('utf8')));
}

async function begin(test: GoogleApp) {
  const start = await test.app.request('/auth/google/start');
  const location = new URL(start.headers.get('location') ?? '');
  const authorize = await fetch(location, { redirect: 'manual' });
  const back = new URL(authorize.headers.get('location') ?? '');
  return { start, location, cookie: flowCookieOf(start), query: back.search };
}

function callback(test: GoogleApp, query: string, cookie?: string) {
  return test.app.request(`/auth/google/callback${query}`, { headers: cookie === undefined ? {} : { Cookie: `${OIDC_COOKIE}=${cookie}` } });
}

function outcome(response: Response) {
  const cookies = response.headers.getSetCookie();
  return {
    status: response.status,
    location: response.headers.get('location'),
    flowDeleted: cookies.some((line) => line.startsWith(`${OIDC_COOKIE}=;`) && /Max-Age=0/.test(line) && /Path=\/api\/auth\/google/.test(line)),
    session: cookies.some((line) => line.startsWith('physalis_session=')),
  };
}

const refused = (code: string) => ({ status: 302, location: `/sign-in?google=${code}`, flowDeleted: true, session: false });

describe('[api:oidc-state-and-pkce] the start and PKCE', () => {
  it('[api:oidc-state-and-pkce] the start redirects to the authorization_endpoint with state, nonce and the S256 code_challenge of the cookie’s code_verifier', async () => {
    const test = googleApp();

    const { start, location, cookie } = await begin(test);

    expect(start.status).toBe(302);
    expect(`${location.origin}${location.pathname}`).toBe(`${fake.issuer}/authorize`);
    const flow = flowOf(cookie.value);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: 'openid email',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    for (const value of [flow.state, flow.nonce, flow.verifier]) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set([flow.state, flow.nonce, flow.verifier]).size).toBe(3);
    expect(flowOf(flowCookieOf(await test.app.request('/auth/google/start')).value).state).not.toBe(flow.state);
    expect(cookie.value).not.toContain(CLIENT_SECRET);
  });

  it('[api:oidc-state-and-pkce] the flow cookie is HttpOnly, SameSite=Lax, Path=/api/auth/google, Max-Age=600, and Secure only with an https origin', async () => {
    const plain = (await begin(googleApp())).cookie.header;
    expect(plain).toMatch(/HttpOnly/);
    expect(plain).toMatch(/SameSite=Lax/);
    expect(plain).toMatch(/Path=\/api\/auth\/google(;|$)/);
    expect(plain).toMatch(/Max-Age=600(;|$)/);
    expect(plain).not.toMatch(/Secure/);

    expect((await begin(googleApp({ config: { secureCookie: true } }))).cookie.header).toMatch(/; Secure/);
  });

  it('[api:oidc-state-and-pkce] the return sends the cookie’s code_verifier to /token (the fake checks it against the code_challenge) and signs in with the session', async () => {
    const test = googleApp();
    const { cookie, query } = await begin(test);

    const response = await callback(test, query, cookie.value);

    expect(outcome(response)).toEqual({ status: 302, location: '/', flowDeleted: true, session: true });
    expect(fake.calls().token).toBe(1);
    expect(test.login).toHaveBeenCalledWith({ provider: 'google', subject: SUB, email: EMAIL, emailVerified: true }, expect.any(Date));
  });

  it('[api:oidc-state-and-pkce] with another flow’s verifier, /token refuses the exchange (invalid_token)', async () => {
    const test = googleApp();
    const first = await begin(test);
    const second = await begin(test);
    const query = new URLSearchParams(first.query);
    query.set('state', flowOf(second.cookie.value).state);

    expect(outcome(await callback(test, `?${query.toString()}`, second.cookie.value))).toEqual(refused('invalid_token'));
    expect(test.login).not.toHaveBeenCalled();
  });
});

describe('[api:oidc-state-invalid] cookie and state first, before anything else', () => {
  async function expectInvalidState(test: GoogleApp, query: string, cookie: string | undefined) {
    const calls = fake.calls();
    expect(outcome(await callback(test, query, cookie))).toEqual(refused('invalid_state'));
    expect(fake.calls().token).toBe(calls.token);
    expect(test.login).not.toHaveBeenCalled();
  }

  it('[api:oidc-state-invalid] without a cookie it is invalid_state, without calling /token or the core', async () => {
    const test = googleApp();
    const { query } = await begin(test);
    await expectInvalidState(test, query, undefined);
    await expectInvalidState(test, query, '');
  });

  it('[api:oidc-state-invalid] a tampered seal (in the HMAC or in the body) and a cookie outside the format are invalid_state', async () => {
    const test = googleApp();
    const { query, cookie } = await begin(test);
    const [body = '', seal = ''] = cookie.value.split('.');
    const flip = (text: string, at: number) => `${text.slice(0, at)}${text[at] === 'A' ? 'B' : 'A'}${text.slice(at + 1)}`;

    await expectInvalidState(test, query, `${body}.${flip(seal, 5)}`);
    await expectInvalidState(test, query, `${flip(body, 3)}.${seal}`);
    await expectInvalidState(test, query, body);
    expect(outcome(await callback(test, query, cookie.value)).location).toBe('/');
  });

  it('[api:oidc-state-invalid] a query state different from the cookie is invalid_state', async () => {
    const test = googleApp();
    const { query, cookie } = await begin(test);
    const changed = new URLSearchParams(query);
    changed.set('state', randomBytes(32).toString('base64url'));

    await expectInvalidState(test, `?${changed.toString()}`, cookie.value);
    changed.delete('state');
    await expectInvalidState(test, `?${changed.toString()}`, cookie.value);
  });

  it('[api:oidc-state-invalid] repeating the same return, with the same cookie, is invalid_state and does not call /token again', async () => {
    const test = googleApp();
    const { query, cookie } = await begin(test);
    expect(outcome(await callback(test, query, cookie.value)).location).toBe('/');
    test.login.mockClear();

    await expectInvalidState(test, query, cookie.value);
    expect(fake.calls().token).toBe(1);
    const next = await begin(test);
    expect(outcome(await callback(test, next.query, next.cookie.value)).location).toBe('/');
  });

  it('[api:oidc-state-invalid] an expired cookie (more than 10 minutes old) is invalid_state', async () => {
    const test = googleApp();
    const { query, cookie } = await begin(test);
    test.clock.set(new Date(test.clock.now().getTime() + 600_000));

    await expectInvalidState(test, query, cookie.value);
  });

  it('[api:oidc-state-invalid] the response does not change whether the profile’s email exists or not', async () => {
    const answers = [];
    for (const email of [EMAIL, 'nobody@example.test']) {
      fake.setProfile({ sub: SUB, email, email_verified: true });
      const test = googleApp();
      const { query } = await begin(test);
      const response = await callback(test, query, undefined);
      answers.push({ ...outcome(response), cookies: response.headers.getSetCookie(), body: await response.text() });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject(refused('invalid_state'));
  });
});

describe('[api:oidc-nonce-and-signature] the checked id_token', () => {
  it.each<[FakeOidcDefect]>([['nonce'], ['key'], ['iss'], ['aud'], ['expired'], ['token_without_id_token']])(
    '[api:oidc-nonce-and-signature] an id_token with a defect %s is invalid_token, without a session',
    async (defect) => {
      const test = googleApp();
      const { query, cookie } = await begin(test);
      fake.setDefect(defect);

      expect(outcome(await callback(test, query, cookie.value))).toEqual(refused('invalid_token'));
      expect(test.login).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['an empty sub', { sub: '', email: EMAIL, email_verified: true }],
    ['a sub with more than 255 characters', { sub: 'x'.repeat(256), email: EMAIL, email_verified: true }],
    ['a malformed email', { sub: SUB, email: 'no-at-sign', email_verified: true }],
  ])('[api:oidc-nonce-and-signature] %s is invalid_token, without a session', async (_name, profile) => {
    fake.setProfile(profile);
    const test = googleApp();
    const { query, cookie } = await begin(test);

    expect(outcome(await callback(test, query, cookie.value))).toEqual(refused('invalid_token'));
    expect(test.login).not.toHaveBeenCalled();
  });

  it.each([
    ['true', true, true],
    ['a string "true"', 'true', true],
    ['false', false, false],
    ['a string "false"', 'false', false],
    ['missing', undefined, false],
    ['1', 1, false],
  ])('[api:oidc-nonce-and-signature] email_verified %s becomes %s; a missing email becomes null', async (_name, claim, expected) => {
    fake.setProfile(claim === undefined ? { sub: SUB, email: null } : { sub: SUB, email: ' Dev@Physalis.Local ', email_verified: claim });
    const test = googleApp();
    const { query, cookie } = await begin(test);

    expect(outcome(await callback(test, query, cookie.value)).location).toBe('/');
    expect(test.login).toHaveBeenCalledWith(
      { provider: 'google', subject: SUB, email: claim === undefined ? null : EMAIL, emailVerified: expected },
      expect.any(Date),
    );
  });
});

describe('[api:metric-chat-and-mcp] the login with Google in the metrics', () => {
  const installed = installMetrics();
  afterAll(async () => {
    await installed.dispose();
  });
  beforeEach(() => {
    installed.reset();
  });

  it('[api:metric-chat-and-mcp] a sign-in counts as ok; the core’s refusal, the invalid state and the unexpected failure count as failed, with no email or code', async () => {
    const accepted = googleApp();
    const first = await begin(accepted);
    expect(outcome(await callback(accepted, first.query, first.cookie.value)).session).toBe(true);
    const refusedByCore = googleApp({ login: () => Promise.resolve({ kind: 'refused', reason: 'no_linked_account' }) });
    const second = await begin(refusedByCore);
    await callback(refusedByCore, second.query, second.cookie.value);
    await callback(accepted, '?state=x&code=y');
    const broken = googleApp({ login: () => Promise.reject(new Error('database down')) });
    const third = await begin(broken);
    await callback(broken, third.query, third.cookie.value);

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.authLogins)).toEqual([
      { attributes: { 'physalis.auth.method': 'google', 'physalis.outcome': 'ok' }, value: 1 },
      { attributes: { 'physalis.auth.method': 'google', 'physalis.outcome': 'failed' }, value: 3 },
    ]);
  });
});

describe('[api:oidc-callback-codes] each return code', () => {
  it.each(['first_access_open', 'email_not_verified', 'no_linked_account'] as const)(
    '[api:oidc-callback-codes] the core’s refusal %s returns to "Sign in" with the code, without a session',
    async (reason) => {
      const test = googleApp({ login: () => Promise.resolve({ kind: 'refused', reason }) });
      const { query, cookie } = await begin(test);

      expect(outcome(await callback(test, query, cookie.value))).toEqual(refused(reason));
      expect(test.logs.parsed()).toContainEqual(expect.objectContaining({ msg: 'Google sign-in refused', code: reason }));
    },
  );

  it('[api:oidc-callback-codes] Google’s error is cancelled, without calling /token', async () => {
    const test = googleApp();
    const { cookie } = await begin(test);
    const { state } = flowOf(cookie.value);

    expect(outcome(await callback(test, `?error=access_denied&state=${state}`, cookie.value))).toEqual(refused('cancelled'));
    expect(fake.calls().token).toBe(0);
  });

  it('[api:oidc-callback-codes] a return without code and without error is invalid_token, without calling /token', async () => {
    const test = googleApp();
    const { cookie } = await begin(test);

    expect(outcome(await callback(test, `?state=${flowOf(cookie.value).state}`, cookie.value))).toEqual(refused('invalid_token'));
    expect(fake.calls().token).toBe(0);
  });

  it('[api:oidc-callback-codes] a code already exchanged (/token refuses with 400) is invalid_token', async () => {
    const first = googleApp();
    const { query, cookie } = await begin(first);
    expect(outcome(await callback(first, query, cookie.value)).location).toBe('/');
    const other = googleApp();

    expect(outcome(await callback(other, query, cookie.value))).toEqual(refused('invalid_token'));
  });

  it.each<[string, FakeOidcDefect]>([
    ['the /token is down (503)', 'token_down'],
    ['the JWKS is down', 'jwks_down'],
    ['the discovery is down', 'discovery_down'],
    ['the discovery with another issuer', 'discovery_issuer'],
  ])('[api:oidc-callback-codes] %s is provider_unavailable', async (_name, defect) => {
    const starting = googleApp();
    const { query, cookie } = await begin(starting);
    fake.setDefect(defect);
    const test = googleApp();

    expect(outcome(await callback(test, query, cookie.value))).toEqual(refused('provider_unavailable'));
    expect(test.login).not.toHaveBeenCalled();
  });

  it.each<[FakeOidcDefect]>([['discovery_down'], ['discovery_issuer']])(
    '[api:oidc-callback-codes] at the start, a discovery defect %s returns to "Sign in" with provider_unavailable, without a flow cookie',
    async (defect) => {
      fake.setDefect(defect);
      const response = await googleApp().app.request('/auth/google/start');

      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/sign-in?google=provider_unavailable');
      expect(response.headers.getSetCookie()).toEqual([]);
    },
  );

  it('[api:oidc-callback-codes] a provider with no response (closed port) is provider_unavailable', async () => {
    const closed = await freePort();
    const response = await googleApp({ config: { issuer: `http://127.0.0.1:${String(closed)}` } }).app.request('/auth/google/start');

    expect(response.headers.get('location')).toBe('/sign-in?google=provider_unavailable');
  });

  it('[api:oidc-callback-codes] the discovery stays cached for 1 hour', async () => {
    const test = googleApp();
    await test.app.request('/auth/google/start');
    await test.app.request('/auth/google/start');
    expect(fake.calls().discovery).toBe(1);

    test.clock.set(new Date(test.clock.now().getTime() + 3_600_000));
    await test.app.request('/auth/google/start');
    expect(fake.calls().discovery).toBe(2);
  });

  it('[api:oidc-callback-codes] an unexpected core failure becomes provider_unavailable, with the cookie erased and a fixed-text log with trace_id', async () => {
    const test = googleApp({ login: () => Promise.reject(new Error(`failure with ${CLIENT_SECRET}`)) });
    const { query, cookie } = await begin(test);

    const response = await callback(test, query, cookie.value);

    expect(outcome(response)).toEqual(refused('provider_unavailable'));
    expect(response.headers.get('content-type')).toBeNull();
    const line = test.logs.parsed().find((entry) => z.object({ msg: z.literal('unexpected failure on the Google return') }).safeParse(entry).success);
    expect(line).toMatchObject({ code: 'provider_unavailable', trace_id: response.headers.get('x-trace-id'), error_type: 'Error' });
    expect(test.logs.text()).not.toContain(CLIENT_SECRET);
  });

  it('[api:oidc-callback-codes] the Location is always a fixed relative path, never a value from the query', async () => {
    const test = googleApp();
    const { query, cookie } = await begin(test);
    const hostile = `${query}&redirect_uri=https://evil.example.test&next=//evil.example.test&from=/settings`;

    expect(outcome(await callback(test, hostile, cookie.value)).location).toBe('/');
    expect(outcome(await callback(test, `?google=https://evil.example.test&state=x`, undefined)).location).toBe('/sign-in?google=invalid_state');
  });
});

describe('[api:oidc-no-config-disabled] without configuration, disabled', () => {
  it('[api:oidc-no-config-disabled] without GOOGLE_*, the start and the return give 404 and /auth/providers says false', async () => {
    const { app } = createTestApp();

    expect((await app.request('/auth/google/start')).status).toBe(404);
    const back = await app.request('/auth/google/callback?code=x&state=y');
    expect(back.status).toBe(404);
    expect(await back.json()).toMatchObject({ error: { code: 'not_found' } });
    const providers = await app.request('/auth/providers');
    expect(providers.status).toBe(200);
    expect(await providers.json()).toEqual({ google: false });
  });

  it('[api:oidc-no-config-disabled] with the configuration, /auth/providers says true', async () => {
    expect(await (await googleApp().app.request('/auth/providers')).json()).toEqual({ google: true });
  });
});

describe('[api:oidc-callback-codes] the calls to the provider', () => {
  it('[api:oidc-callback-codes] only https, or http on loopback, counts as the provider address', () => {
    expect(isProviderUrl('https://accounts.google.com/o/oauth2/v2/auth')).toBe(true);
    expect(isProviderUrl('http://127.0.0.1:4000/token')).toBe(true);
    expect(isProviderUrl('http://localhost:4000/token')).toBe(true);
    expect(isProviderUrl('http://accounts.google.com/token')).toBe(false);
    expect(isProviderUrl('ftp://127.0.0.1/token')).toBe(false);
    expect(isProviderUrl('is not a url')).toBe(false);
  });

  it('[api:oidc-callback-codes] the provider’s response is read up to the limit: past it, it is provider_unavailable', async () => {
    expect(await readLimited(new Response(null))).toBe('');
    expect(await readLimited(new Response('x'.repeat(PROVIDER_RESPONSE_LIMIT_BYTES)))).toHaveLength(PROVIDER_RESPONSE_LIMIT_BYTES);
    await expect(readLimited(new Response('x'.repeat(PROVIDER_RESPONSE_LIMIT_BYTES + 1)))).rejects.toMatchObject({ code: 'provider_unavailable' });
    await expect(fetchProvider(`http://127.0.0.1:${String(await freePort())}/`)).rejects.toMatchObject({ code: 'provider_unavailable' });
  });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}
