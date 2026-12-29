import { createCore, type ApiCore } from '@physalis/core';
import { startTelemetry, type TelemetryHandle } from '@physalis/telemetry';
import { openTestDb, type TestDb } from '@physalis/testing';
import { startFakeOidc, type FakeOidc } from '@physalis/testing/oidc';
import { InMemoryLogRecordExporter, type ReadableLogRecord } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { JSON_HEADERS, sessionTokenOf } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';
import { createApp } from '../../app.ts';
import { OIDC_COOKIE } from './google-oidc.ts';
import { listen, type RunningServer } from '../../platform/server.ts';

class KeptSpans extends InMemorySpanExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

class KeptLogs extends InMemoryLogRecordExporter {
  override shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const random = (prefix: string) => `${prefix}${randomBytes(12).toString('base64url')}`;
const CLIENT_ID = random('client-');
const CLIENT_SECRET = random('secret-');
const REDIRECT_URI = `${ORIGIN}/api/auth/google/callback`;
const PASSWORD = random('Password-');
const EMAIL = `${random('google-').toLowerCase()}@example.test`;
const SUB = random('sub-');

const clock = movableClock(new Date());
const spanExporter = new KeptSpans();
const logExporter = new KeptLogs();
const logs = memoryLogger();
let telemetry: TelemetryHandle;
let testDb: TestDb;
let core: ApiCore;
let fake: FakeOidc;
let server: RunningServer;

beforeAll(async () => {
  telemetry = startTelemetry({
    serviceName: 'physalis-api-test',
    environment: 'test',
    otlpEndpoint: 'http://127.0.0.1:4318',
    enabled: true,
    spanExporter,
    logExporter,
    scheduledDelayMillis: 10,
  });
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await core.createAccount({ email: EMAIL, displayName: 'Person from Google', workspaceName: 'Home of Google', password: PASSWORD });
  fake = await startFakeOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI });
  const app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: {
      allowedOrigins: [ORIGIN],
      secureCookies: false,
      validateResponses: true,
      mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] },
      google: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, issuer: fake.issuer, redirectUri: REDIRECT_URI, secureCookie: false },
    },
    logger: logs.logger,
  });
  server = await listen(app, { port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await server.close();
  await fake.close();
  await testDb.dispose();
});

const url = (path: string) => `http://127.0.0.1:${String(server.port)}${path}`;

async function signIn() {
  const start = await fetch(url('/auth/google/start'), { redirect: 'manual' });
  const flowHeader = start.headers.getSetCookie().find((line) => line.startsWith(`${OIDC_COOKIE}=`)) ?? '';
  const flowCookie = flowHeader.split(';')[0] ?? '';
  const authorize = await fetch(start.headers.get('location') ?? '', { redirect: 'manual' });
  const back = new URL(authorize.headers.get('location') ?? '');
  const callback = await fetch(url(`/auth/google/callback${back.search}`), { redirect: 'manual', headers: { Cookie: flowCookie } });
  return { start, flowCookie, back, callback };
}

const attributesOf = (response: Response) =>
  (response.headers.getSetCookie().find((line) => line.startsWith('physalis_session=')) ?? '').replace(/^physalis_session=[^;]*/, '');

describe('[api:oidc-session-same-as-password] the Google session is the same as the password-login session', () => {
  it('[api:oidc-session-same-as-password] the return opens the session with the physalis_session cookie and the same attributes, /me responds, and logout revokes it', async () => {
    fake.setProfile({ sub: SUB, email: EMAIL.toUpperCase(), email_verified: true });

    const { callback } = await signIn();

    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toBe('/');
    const token = sessionTokenOf(callback);
    const password = await fetch(url('/auth/login'), { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
    expect(password.status).toBe(200);
    expect(attributesOf(callback)).not.toBe('');
    expect(attributesOf(callback)).toBe(attributesOf(password));

    const me = await fetch(url('/me'), { headers: { Cookie: `physalis_session=${token}` } });
    expect(me.status).toBe(200);
    expect(z.object({ user: z.object({ email: z.string() }) }).parse(await me.json()).user.email).toBe(EMAIL);

    const logout = await fetch(url('/auth/logout'), { method: 'POST', headers: { Origin: ORIGIN, Cookie: `physalis_session=${token}` } });
    expect(logout.status).toBe(204);
    expect((await fetch(url('/me'), { headers: { Cookie: `physalis_session=${token}` } })).status).toBe(401);

    fake.setProfile({ sub: SUB, email: 'other-email@example.test', email_verified: false });
    const again = (await signIn()).callback;
    expect(again.headers.get('location')).toBe('/');
    expect((await fetch(url('/me'), { headers: { Cookie: `physalis_session=${sessionTokenOf(again)}` } })).status).toBe(200);
  });
});

describe('[api:oidc-log-no-secret] flow secrets kept out of logs, spans and responses', () => {
  it('[api:oidc-log-no-secret] success, refusal and provider failure: neither the client secret, nor the code, nor the code_verifier, nor the id_token leaves', async () => {
    const secrets: Record<string, string> = { 'secret of the client': CLIENT_SECRET };
    const responses: string[] = [];
    const keep = async (response: Response) => {
      responses.push(JSON.stringify([...response.headers]), await response.text());
    };

    const profiles = [
      { sub: SUB, email: EMAIL, email_verified: true },
      { sub: random('sub-'), email: 'nobody@example.test', email_verified: true },
      { sub: SUB, email: EMAIL, email_verified: true },
    ];
    for (const [index, profile] of profiles.entries()) {
      fake.setProfile(profile);
      fake.setDefect(index === 2 ? 'token_down' : null);
      const { start, flowCookie, back, callback } = await signIn();
      responses.push(start.headers.get('location') ?? '');
      await keep(callback);
      const flow = z
        .object({ verifier: z.string() })
        .parse(JSON.parse(Buffer.from(flowCookie.slice(OIDC_COOKIE.length + 1).split('.')[0] ?? '', 'base64url').toString('utf8')));
      secrets[`code ${String(index)}`] = back.searchParams.get('code') ?? '';
      secrets[`code_verifier ${String(index)}`] = flow.verifier;
      secrets[`seal ${String(index)}`] = flowCookie.split('.')[1] ?? '';
      expect(callback.headers.get('location')).toBe(['/', '/sign-in?google=no_linked_account', '/sign-in?google=provider_unavailable'][index]);
    }
    fake.setDefect(null);
    secrets['id_token'] = fake.lastIdToken() ?? '';
    for (const [what, secret] of Object.entries(secrets)) expect(secret.length, what).toBeGreaterThan(8);

    await telemetry.shutdown();
    const spans = spanExporter.getFinishedSpans();
    const records = logExporter.getFinishedLogRecords();
    expect(new Set(spans.map((span) => span.name))).toContain('auth.login_identity');
    expect(logs.text()).toContain('Google sign-in refused');
    const exportedSpan = (span: ReadableSpan) =>
      JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status, resource: span.resource.attributes });
    const exportedLog = (record: ReadableLogRecord) => JSON.stringify({ body: record.body, attributes: record.attributes, resource: record.resource.attributes });
    const outputs = {
      'log lines': logs.text(),
      spans: spans.map(exportedSpan).join('\n'),
      'exported logs': records.map(exportedLog).join('\n'),
      answers: responses.join('\n'),
    };
    for (const [where, text] of Object.entries(outputs)) {
      for (const [what, secret] of Object.entries(secrets)) {
        expect(text.includes(secret), `${what} appeared in ${where}`).toBe(false);
      }
    }
    for (const span of spans.filter((item) => item.name === 'auth.login_identity')) {
      expect(JSON.stringify(span.attributes)).not.toContain(SUB);
      expect(JSON.stringify(span.attributes)).not.toContain(EMAIL);
    }
  });
});
