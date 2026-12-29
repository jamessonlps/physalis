import { createCore, migrateDatabase, throttleKeyHash, type ApiCore } from '@physalis/core';
import { startTelemetry, type TelemetryHandle } from '@physalis/telemetry';
import { openTestDb, type TestDb } from '@physalis/testing';
import { InMemoryLogRecordExporter, type ReadableLogRecord } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JSON_HEADERS, sessionTokenOf } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';
import { startApi, type RunningApi } from '../../../test-kit/mcp-kit.ts';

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
const clock = movableClock(new Date());
const spanExporter = new KeptSpans();
const logExporter = new KeptLogs();

const PASSWORD = random('Password-');
const NEW_PASSWORD = random('New-');
const WRONG_PASSWORD = random('Wrong-');
const EMAIL = `${random('account-').toLowerCase()}@example.test`;
const NEW_EMAIL = `${random('new-').toLowerCase()}@example.test`;
const NAME = random('Name-');
const NEW_NAME = random('Another-');
const FIRST_EMAIL = `${random('first-').toLowerCase()}@example.test`;
const FIRST_NAME = random('First-');
const FIRST_PASSWORD = random('Initial-');

let telemetry: TelemetryHandle;
let seeded: TestDb;
let empty: TestDb;
let core: ApiCore;
let api: RunningApi;
let firstApi: RunningApi;
let userId: string;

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
  seeded = await openTestDb();
  empty = await openTestDb({ template: 'template0' });
  await migrateDatabase(empty.connectionString);
  core = createCore(seeded.db);
  api = await startApi(core, clock);
  firstApi = await startApi(createCore(empty.db), clock);
  userId = (await core.createAccount({ email: EMAIL, displayName: NAME, workspaceName: 'Home of the round', password: PASSWORD })).userId;
});

afterAll(async () => {
  await api.close();
  await firstApi.close();
  await seeded.dispose();
  await empty.dispose();
});

const exportedSpan = (span: ReadableSpan) =>
  JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status, resource: span.resource.attributes });
const exportedLog = (record: ReadableLogRecord) => JSON.stringify({ body: record.body, attributes: record.attributes, severity: record.severityText, resource: record.resource.attributes });

function call(target: RunningApi, path: string, method: string, body: unknown, cookie?: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${String(target.port)}${path}`, {
    method,
    headers: { ...JSON_HEADERS, Origin: ORIGIN, ...(cookie === undefined ? {} : { Cookie: cookie }) },
    body: JSON.stringify(body),
  });
}

describe('[api:account-log-no-secret] secrets kept out of logs and spans on the account routes', () => {
  it('[api:account-log-no-secret] password change, profile and first access, with success, refusal and lockout: nothing sensitive leaves', async () => {
    const login = await call(api, '/auth/login', 'POST', { email: EMAIL, password: PASSWORD });
    expect(login.status).toBe(200);
    const cookieValue = sessionTokenOf(login);
    const cookie = `physalis_session=${cookieValue}`;

    for (let i = 0; i < 5; i += 1) expect((await call(api, '/auth/password', 'POST', { currentPassword: WRONG_PASSWORD, newPassword: NEW_PASSWORD }, cookie)).status).toBe(422);
    expect((await call(api, '/auth/password', 'POST', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, cookie)).status).toBe(429);
    clock.set(new Date(clock.now().getTime() + 5 * 60_000));
    expect((await call(api, '/auth/password', 'POST', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD }, cookie)).status).toBe(200);

    expect((await call(api, '/me', 'PATCH', { email: NEW_EMAIL, currentPassword: WRONG_PASSWORD }, cookie)).status).toBe(422);
    expect((await call(api, '/me', 'PATCH', { name: NEW_NAME, timezone: 'Europe/Lisbon', email: NEW_EMAIL, currentPassword: NEW_PASSWORD }, cookie)).status).toBe(200);

    const first = { name: FIRST_NAME, email: FIRST_EMAIL, password: FIRST_PASSWORD, workspaceName: 'Home first', timezone: 'UTC' };
    const created = await call(firstApi, '/auth/first-access', 'POST', first);
    expect(created.status).toBe(201);
    const firstCookie = sessionTokenOf(created);
    for (let i = 0; i < 5; i += 1) expect((await call(api, '/auth/first-access', 'POST', first)).status).toBe(404);
    expect((await call(api, '/auth/first-access', 'POST', first)).status).toBe(429);

    await telemetry.shutdown();
    const spans = spanExporter.getFinishedSpans();
    const records = logExporter.getFinishedLogRecords();
    const spanNames = new Set(spans.map((span) => span.name));
    for (const name of ['auth.change_password', 'auth.update_profile', 'auth.first_access', 'auth.throttle']) expect(spanNames).toContain(name);
    const logLines = api.logs.text() + firstApi.logs.text();
    expect(logLines).toContain('password change blocked for too many attempts');
    expect(logLines).toContain('first access blocked for too many attempts');

    const secrets: Record<string, string> = {
      password: PASSWORD,
      'new password': NEW_PASSWORD,
      'wrong password': WRONG_PASSWORD,
      'first access password': FIRST_PASSWORD,
      email: EMAIL,
      'new email': NEW_EMAIL,
      'first access email': FIRST_EMAIL,
      name: NAME,
      'new name': NEW_NAME,
      'first access name': FIRST_NAME,
      cookie: cookieValue,
      'first access cookie': firstCookie,
      'login throttle key': throttleKeyHash(EMAIL),
      'password change throttle key': userId,
      'password change throttle key hash': throttleKeyHash(userId),
    };
    const outputs = { 'log lines': logLines, spans: spans.map(exportedSpan).join('\n'), 'exported logs': records.map(exportedLog).join('\n') };
    for (const [where, text] of Object.entries(outputs)) {
      for (const [what, secret] of Object.entries(secrets)) {
        expect(text.includes(secret), `${what} appeared in ${where}`).toBe(false);
      }
    }
  });
});
