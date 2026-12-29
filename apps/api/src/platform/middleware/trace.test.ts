import { ErrorResponse } from '@physalis/contracts';
import { SPAN_NAMES, startTelemetry, withSpan, type TelemetryHandle } from '@physalis/telemetry';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BEARER, DOWNLOAD_TICKET, ORIGIN, TOKEN, WORKSPACE_ID, createTestApp, jsonInit, steppingClock } from '../../../test-kit/fake-core.ts';

const TRACE_ID = /^[0-9a-f]{32}$/;
let telemetry: TelemetryHandle | undefined;

afterEach(async () => {
  await telemetry?.shutdown();
  telemetry = undefined;
});

describe('[api:error-with-trace] trace_id on every response, error and log', () => {
  it('[api:error-with-trace] every response carries X-Trace-Id: success, 401, 403, 404, 422 and 500', async () => {
    const { app } = createTestApp({ core: { getTask: () => Promise.reject(new Error('it broke')) } });
    const task = `/workspaces/${WORKSPACE_ID}/tasks/TASK-1`;

    const responses = await Promise.all([
      app.request('/health'),
      app.request('/me'),
      app.request('/auth/login', jsonInit({})),
      app.request('/does-not-exist'),
      app.request('/workspaces/x/tasks/TASK-1', { headers: BEARER }),
      app.request(task, { headers: BEARER }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 401, 403, 404, 422, 500]);
    for (const response of responses) expect(response.headers.get('X-Trace-Id')).toMatch(TRACE_ID);
  });

  it('[api:error-with-trace] the error body\'s traceId is the X-Trace-Id header\'s', async () => {
    const { app } = createTestApp();

    const response = await app.request('/me');

    expect(ErrorResponse.parse(await response.json()).error.traceId).toBe(response.headers.get('X-Trace-Id'));
  });

  it('[api:error-with-trace] each request gets a new trace_id when there is no telemetry', async () => {
    const { app } = createTestApp();

    const ids = await Promise.all(Array.from({ length: 20 }, async () => (await app.request('/health')).headers.get('X-Trace-Id')));

    expect(new Set(ids).size).toBe(20);
  });

  it('[api:error-with-trace] with an active span (the HTTP instrumentation\'s), it uses its trace_id in the header, the error and the log', async () => {
    const spans = new InMemorySpanExporter();
    telemetry = startTelemetry({
      serviceName: 'test-api',
      environment: 'test',
      otlpEndpoint: 'http://127.0.0.1:4318',
      enabled: true,
      spanExporter: spans,
      logExporter: new InMemoryLogRecordExporter(),
    });
    const { app, logs } = createTestApp();

    const { traceId, response } = await withSpan(
      SPAN_NAMES.taskRead,
      { workspace_id: WORKSPACE_ID, session_id: 'none', feature: 'tasks' },
      async (span) => ({ traceId: span.spanContext().traceId, response: await app.request('/me') }),
    );

    expect(response.headers.get('X-Trace-Id')).toBe(traceId);
    expect(ErrorResponse.parse(await response.json()).error.traceId).toBe(traceId);
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ trace_id: traceId, path: '/me', status: 401 }));
  });

  it('[api:request-log-redacts-ticket] the request log of a GET /mcp/downloads/<ticket> and of a POST /mcp/uploads/<ticket> has {ticket} and never the ticket', async () => {
    const { app, logs } = createTestApp({ core: { agentDownloadByTicket: () => Promise.resolve(null), agentUploadByTicket: () => Promise.resolve(null) } });

    await app.request(`/mcp/downloads/${DOWNLOAD_TICKET}?x=1`);
    await app.request(`/mcp/uploads/${DOWNLOAD_TICKET}`, { method: 'POST', body: 'a' });
    await app.request(`/MCP//downloads/${DOWNLOAD_TICKET}`);

    expect(logs.text()).not.toContain(DOWNLOAD_TICKET);
    const requests = logs.parsed().map((line) => z.object({ msg: z.string(), path: z.string().optional(), status: z.number().optional() }).parse(line)).filter((line) => line.msg === 'request');
    expect(requests.map((line) => line.path)).toEqual(['/mcp/downloads/{ticket}', '/mcp/uploads/{ticket}', '/MCP//downloads/{ticket}']);
    expect(requests.map((line) => line.status)).toEqual([401, 401, 404]);
  });

  it('[api:error-with-trace] the request log has trace_id, method, path, status and duration, and nothing of the body, the query, the cookie or the password', async () => {
    const { app, logs } = createTestApp({
      core: { login: () => Promise.resolve(null), searchTasks: () => Promise.resolve({ items: [], nextCursor: null }) },
      clock: steppingClock(new Date('2026-11-06T12:00:00.000Z'), 7),
    });

    const login = await app.request('/auth/login', jsonInit({ email: 'dev@physalis.local', password: 'hunter2-secret' }, { Origin: ORIGIN }));
    await app.request(`/workspaces/${WORKSPACE_ID}/search/tasks?q=confidential-zephyrus`, {
      headers: { Cookie: `physalis_session=${TOKEN}`, Authorization: `Bearer ${TOKEN}` },
    });

    const lines = logs.parsed();
    expect(lines).toEqual([
      expect.objectContaining({ level: 'info', msg: 'request', trace_id: login.headers.get('X-Trace-Id'), method: 'POST', path: '/auth/login', status: 401 }),
      expect.objectContaining({ level: 'info', msg: 'request', method: 'GET', path: `/workspaces/${WORKSPACE_ID}/search/tasks`, status: 200 }),
    ]);
    for (const line of lines) {
      const duration = z.object({ duration_ms: z.number() }).parse(line).duration_ms;
      expect(duration).toBeGreaterThan(0);
      expect(duration % 7).toBe(0);
    }
    for (const secret of ['hunter2', 'dev@physalis.local', 'zephyrus', TOKEN, 'physalis_session']) {
      expect(logs.text()).not.toContain(secret);
    }
  });

  it('[api:health-no-log] GET /health/live and /health/ready with 2xx do not generate a log line, and the other routes keep logging', async () => {
    const { app, logs } = createTestApp({ core: { ping: () => Promise.resolve('ok') } });

    await app.request('/health/live');
    await app.request('/health/ready');
    expect(logs.lines).toEqual([]);

    await app.request('/health');
    await app.request('/me');
    expect(logs.parsed()).toEqual([
      expect.objectContaining({ level: 'info', msg: 'request', method: 'GET', path: '/health', status: 200 }),
      expect.objectContaining({ level: 'info', msg: 'request', method: 'GET', path: '/me', status: 401 }),
    ]);
  });

  it('[api:health-no-log] the 503 of /health/ready generates a warn line, with the trace_id and no body', async () => {
    const { app, logs } = createTestApp({ core: { ping: () => Promise.resolve('unavailable') } });

    const response = await app.request('/health/ready');

    expect(response.status).toBe(503);
    expect(logs.parsed()).toEqual([
      expect.objectContaining({ level: 'warn', msg: 'request', trace_id: response.headers.get('X-Trace-Id'), method: 'GET', path: '/health/ready', status: 503 }),
    ]);
    expect(logs.text()).not.toContain('The database did not respond');
  });

  it('[api:health-no-log] only the probes\' GET stays quiet: another method on the same path is logged normally', async () => {
    const { app, logs } = createTestApp();

    await app.request('/health/live', { method: 'POST' });

    expect(logs.parsed()).toEqual([expect.objectContaining({ level: 'info', method: 'POST', path: '/health/live' })]);
  });

  it('[api:error-with-trace] the unexpected-error response and the error\'s log use the same trace_id', async () => {
    const { app, logs } = createTestApp({ core: { getTask: () => Promise.reject(new Error('it broke')) } });

    const response = await app.request(`/workspaces/${WORKSPACE_ID}/tasks/TASK-1`, { headers: BEARER });

    const traceId = ErrorResponse.parse(await response.json()).error.traceId;
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ level: 'error', msg: 'unexpected error', trace_id: traceId, error_type: 'Error' }));
    expect(logs.text()).not.toContain('it broke');
  });
});
