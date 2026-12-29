import { CreateConnectionResponse, CreateTaskToolOutput, MeResponse } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { startTelemetry, type TelemetryHandle } from '@physalis/telemetry';
import { openTestDb, type TestDb } from '@physalis/testing';
import { InMemoryLogRecordExporter, type ReadableLogRecord } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type RunningApi } from '../../../test-kit/mcp-kit.ts';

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

const DEV_EMAIL = 'dev@physalis.local';
const clock = movableClock(new Date());
const spanExporter = new KeptSpans();
const logExporter = new KeptLogs();

const PASSWORD = `Password-${randomBytes(18).toString('base64url')}`;
const WRONG_PASSWORD = `Wrong-${randomBytes(18).toString('base64url')}`;

let telemetry: TelemetryHandle;
let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;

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
  api = await startApi(core, clock);
  expect(await core.setPassword(DEV_EMAIL, PASSWORD, clock.now())).not.toBeNull();
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const url = (path: string) => `http://127.0.0.1:${String(api.port)}${path}`;

const exportedSpan = (span: ReadableSpan) =>
  JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status, resource: span.resource.attributes });
const exportedLog = (record: ReadableLogRecord) => JSON.stringify({ body: record.body, attributes: record.attributes, severity: record.severityText, resource: record.resource.attributes });

describe('[api:log-no-secret] secrets out of the logs and spans', () => {
  it('[api:log-no-secret] login, MCP token, session and MCP write: neither the password, nor the psp_ token, nor the cookie, nor the DATABASE_URL come out', async () => {
    const wrong = await fetch(url('/auth/login'), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: DEV_EMAIL, password: WRONG_PASSWORD }) });
    expect(wrong.status).toBe(401);
    const login = await fetch(url('/auth/login'), { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: JSON.stringify({ email: DEV_EMAIL, password: PASSWORD }) });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().find((header) => header.startsWith('physalis_session='))?.split(';')[0] ?? '';
    const cookieValue = cookie.slice('physalis_session='.length);
    expect(cookieValue.length).toBeGreaterThan(20);
    const workspaceId = MeResponse.parse(await login.json()).workspaces[0]?.id ?? '';
    const asPerson = (body: unknown): RequestInit => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: cookie, 'Idempotency-Key': randomUUID() },
      body: JSON.stringify(body),
    });

    const issued = await fetch(url(`/workspaces/${workspaceId}/connections`), asPerson({ name: `Agent ${randomUUID().slice(0, 8)}`, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }));
    expect(issued.status).toBe(201);
    const { token: issuedToken, connection: mcpToken } = CreateConnectionResponse.parse(await issued.json());
    const token = issuedToken ?? '';
    expect(token.startsWith('psp_')).toBe(true);

    const hierarchy = await core.getHierarchy({ workspaceId, actorId: mcpToken.agent.id });
    const listId = hierarchy.spaces.flatMap((space) => [...space.lists, ...space.folders.flatMap((folder) => folder.lists)])[0]?.id ?? '';
    const mcp = await connectClient(api.mcpUrl, token);
    try {
      const created = structured(await mcp.call('create_task', { listId, title: 'Write of the round', idempotencyKey: 'round-1' }), CreateTaskToolOutput);
      expect(created.replayed).toBe(false);
      await mcp.call('update_task', { taskId: created.id, expectedRevision: created.revision, changes: { priority: 'high' }, idempotencyKey: 'round-2' });
      expect(errorOf(await mcp.call('get_item', { id: randomUUID() })).code).toBe('not_found');
    } finally {
      await mcp.close();
    }
    expect((await fetch(url('/auth/logout'), { method: 'POST', headers: { Origin: ORIGIN, Cookie: cookie } })).status).toBe(204);

    await telemetry.shutdown();
    const spans = spanExporter.getFinishedSpans();
    const records = logExporter.getFinishedLogRecords();
    const spanNames = new Set(spans.map((span) => span.name));
    for (const name of ['auth.login', 'mcp_token.create', 'mcp_tool.call', 'task.create', 'task.update']) expect(spanNames).toContain(name);
    expect(records.length).toBeGreaterThan(5);
    expect(api.logs.lines.length).toBeGreaterThan(5);

    const databaseUrl = testDb.connectionString;
    const secrets: Record<string, string> = {
      password: PASSWORD,
      'wrong password': WRONG_PASSWORD,
      'psp_ token': token,
      'secret part of the token': token.slice('psp_'.length),
      cookie: cookieValue,
      DATABASE_URL: databaseUrl,
      'database password': decodeURIComponent(new URL(databaseUrl).password),
    };
    const outputs = { 'log lines': api.logs.text(), spans: spans.map(exportedSpan).join('\n'), 'exported logs': records.map(exportedLog).join('\n') };
    for (const [where, text] of Object.entries(outputs)) {
      for (const [what, secret] of Object.entries(secrets)) {
        expect(secret.length, what).toBeGreaterThan(5);
        expect(text.includes(secret), `${what} in ${where}`).toBe(false);
      }
    }
  });
});
