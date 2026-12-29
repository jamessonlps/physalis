import { ErrorResponse, ListPlansOutput, PlanDecisionResponse, PlanOutput, conflict, notFound, validation, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, MCP_TOKEN_TEXT, ORIGIN, OTHER_WORKSPACE_ID, TASK, TOKEN, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const PLAN_ID = '019a0000-0000-7000-8000-0000000000a1';
const NOW = new Date('2026-11-19T15:05:00.000Z');
const LIST_URL = (workspace: string = WORKSPACE_ID) => `/workspaces/${workspace}/plans`;
const PLAN_URL = (workspace: string = WORKSPACE_ID, plan: string = PLAN_ID) => `/workspaces/${workspace}/plans/${plan}`;
const KEY = { 'Idempotency-Key': 'decide-1' };
const HEADERS = { ...BEARER, ...KEY };

const PLAN = PlanOutput.parse({
  id: PLAN_ID,
  title: 'Archive the old ones',
  kind: 'archive',
  session: { id: '019a0000-0000-7000-8000-0000000000a2', name: 'Organize' },
  agentActorId: '019a0000-0000-7000-8000-0000000000a3',
  createdAt: '2026-11-19T15:00:00.000Z',
  expiresAt: '2026-11-19T15:15:00.000Z',
  state: 'pending',
  hash: 'a'.repeat(64),
  operations: [{ kind: 'archive', taskId: TASK.id, expectedRevision: 1, subtaskCount: 0 }],
  labels: { tasks: { [TASK.id]: { ref: TASK.ref, title: TASK.title } }, lists: {}, statuses: {}, actors: {}, tags: {}, fields: {}, options: {} },
  decidedByActorId: null,
  decidedAt: null,
  outcome: null,
});
const APPLIED = PlanDecisionResponse.parse({
  plan: { ...PLAN, state: 'applied', decidedByActorId: ACTOR_ID, decidedAt: NOW.toISOString(), outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } },
  changed: true,
});
const REJECTED = PlanDecisionResponse.parse({ plan: { ...PLAN, state: 'rejected', decidedByActorId: ACTOR_ID, decidedAt: NOW.toISOString() }, changed: true });
const PAGE = ListPlansOutput.parse({ items: [PLAN], nextCursor: null, pendingCount: 1 });

function create(overrides: Partial<ApiCore> = {}) {
  const listPlans = vi.fn<ApiCore['listPlans']>(() => Promise.resolve(PAGE));
  const getPlan = vi.fn<ApiCore['getPlan']>(() => Promise.resolve(PLAN));
  const approvePlan = vi.fn<ApiCore['approvePlan']>(() => Promise.resolve({ response: APPLIED, replayed: false }));
  const rejectPlan = vi.fn<ApiCore['rejectPlan']>(() => Promise.resolve({ response: REJECTED, replayed: false }));
  const { app } = createTestApp({ core: { listPlans, getPlan, approvePlan, rejectPlan, ...overrides }, clock: { now: () => NOW } });
  return { app, listPlans, getPlan, approvePlan, rejectPlan };
}

function post(headers: Record<string, string>): RequestInit {
  return { method: 'POST', headers };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const DECISIONS = [
  { name: 'approve', path: 'approve', method: 'approvePlan', response: APPLIED },
  { name: 'reject', path: 'reject', method: 'rejectPlan', response: REJECTED },
] as const;

describe('[api:plans] the plan routes', () => {
  it('[api:plans] the list passes state, cursor and limit to the core with the clock; without them, the input goes empty', async () => {
    const { app, listPlans } = create();

    const plain = await app.request(LIST_URL(), { headers: BEARER });
    const filtered = await app.request(`${LIST_URL()}?state=pending&cursor=abc&limit=10`, { headers: BEARER });

    expect([plain.status, filtered.status]).toEqual([200, 200]);
    expect(ListPlansOutput.parse(await plain.json())).toEqual(PAGE);
    expect(listPlans.mock.calls.map((call) => call[1])).toEqual([{}, { state: 'pending', cursor: 'abc', limit: 10 }]);
    expect(listPlans.mock.calls[0]?.[0]).toEqual({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: plain.headers.get('X-Trace-Id') });
    expect(listPlans.mock.calls[0]?.[2]).toEqual(NOW);
  });

  it.each([
    ['limit=0', ['query', 'limit'], 'too_small'],
    ['limit=51', ['query', 'limit'], 'too_big'],
    ['limit=many', ['query', 'limit'], 'invalid_type'],
    ['state=archived', ['query', 'state'], 'invalid_value'],
    ['cursor=', ['query', 'cursor'], 'too_small'],
  ])('[api:plans] the query %s gives 422 pointing to the field, without calling the core', async (query, path, code) => {
    const { app, listPlans } = create();

    expect(await issuesOf(await app.request(`${LIST_URL()}?${query}`, { headers: BEARER }))).toEqual([{ path, code }]);
    expect(listPlans).not.toHaveBeenCalled();
  });

  it('[api:plans] the read passes the id and the clock to the core; invalid id gives 422 and the plan that does not exist, 404', async () => {
    const { app, getPlan } = create();

    const found = await app.request(PLAN_URL(), { headers: BEARER });
    expect(found.status).toBe(200);
    expect(PlanOutput.parse(await found.json())).toEqual(PLAN);
    expect(getPlan).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: found.headers.get('X-Trace-Id') }, PLAN_ID, NOW);
    expect((await issuesOf(await app.request(PLAN_URL(WORKSPACE_ID, 'PLAN-1'), { headers: BEARER }))).map((issue) => issue.path)).toEqual([['path', 'planId']]);
    expect(getPlan).toHaveBeenCalledTimes(1);

    const missing = create({ getPlan: () => Promise.reject(new DomainFailure(notFound('plan'))) });
    const response = await missing.app.request(PLAN_URL(), { headers: BEARER });
    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'plan' });
  });

  it.each(DECISIONS)('[api:plans] $name passes the id, the key and the clock to the core and returns 200 without the repetition header', async ({ path, method, response: expected }) => {
    const created = create();

    const response = await created.app.request(`${PLAN_URL()}/${path}`, post(HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(PlanDecisionResponse.parse(await response.json())).toEqual(expected);
    expect(created[method]).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, PLAN_ID, 'decide-1', NOW);
  });

  it.each(DECISIONS)('[api:plans] $name: the repetition returns 200 with Idempotency-Replayed: true', async ({ path, response: expected }) => {
    const { app } = create({
      approvePlan: () => Promise.resolve({ response: expected, replayed: true }),
      rejectPlan: () => Promise.resolve({ response: expected, replayed: true }),
    });

    const response = await app.request(`${PLAN_URL()}/${path}`, post(HEADERS));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it.each(DECISIONS)('[api:plans] $name: without Idempotency-Key, or with an invalid key, gives 422 in the header without calling the core', async ({ path }) => {
    const { app, approvePlan, rejectPlan } = create();

    const missing = await issuesOf(await app.request(`${PLAN_URL()}/${path}`, post(BEARER)));
    const spaced = await issuesOf(await app.request(`${PLAN_URL()}/${path}`, post({ ...BEARER, 'Idempotency-Key': 'has space' })));

    expect(missing).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(spaced.map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(approvePlan).not.toHaveBeenCalled();
    expect(rejectPlan).not.toHaveBeenCalled();
  });

  it.each(DECISIONS)('[api:plans] $name: 404, 409 and 422 from the core come out with the resource, the reason and their codes', async ({ path }) => {
    const reject = (error: DomainFailure) => () => Promise.reject(error);
    const missing = create({ approvePlan: reject(new DomainFailure(notFound('plan'))), rejectPlan: reject(new DomainFailure(notFound('plan'))) });
    const reused = create({ approvePlan: reject(new DomainFailure(conflict('idempotency'))), rejectPlan: reject(new DomainFailure(conflict('idempotency'))) });
    const invalid = validation([{ path: ['planId'], code: 'invalid_format' }]);
    const refused = create({ approvePlan: reject(new DomainFailure(invalid)), rejectPlan: reject(new DomainFailure(invalid)) });
    const forbidden = create({ approvePlan: reject(new DomainFailure({ kind: 'forbidden' })), rejectPlan: reject(new DomainFailure({ kind: 'forbidden' })) });

    const notFoundResponse = await missing.app.request(`${PLAN_URL()}/${path}`, post(HEADERS));
    const conflictResponse = await reused.app.request(`${PLAN_URL()}/${path}`, post(HEADERS));
    const forbiddenResponse = await forbidden.app.request(`${PLAN_URL()}/${path}`, post(HEADERS));

    expect(notFoundResponse.status).toBe(404);
    expect(ErrorResponse.parse(await notFoundResponse.json()).error.details).toEqual({ resource: 'plan' });
    expect(conflictResponse.status).toBe(409);
    expect(ErrorResponse.parse(await conflictResponse.json()).error).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    expect(await issuesOf(await refused.app.request(`${PLAN_URL()}/${path}`, post(HEADERS)))).toEqual([{ path: ['planId'], code: 'invalid_format' }]);
    expect(forbiddenResponse.status).toBe(403);
  });

  it.each(DECISIONS)('[api:plans] $name: the MCP token gets 401; without credentials and with a foreign Origin, 403; the cookie with an allowed Origin opens', async ({ path }) => {
    const { app, approvePlan, rejectPlan } = create();
    const url = `${PLAN_URL()}/${path}`;

    const mcp = await app.request(url, post({ Authorization: `Bearer ${MCP_TOKEN_TEXT}`, ...KEY }));
    const none = await app.request(url, post(KEY));
    const evil = await app.request(url, post({ ...HEADERS, Origin: 'http://evil.example' }));
    const cookie = await app.request(url, post({ Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([mcp.status, none.status, evil.status, cookie.status]).toEqual([401, 403, 403, 200]);
    expect(approvePlan.mock.calls.length + rejectPlan.mock.calls.length).toBe(1);
  });

  it('[api:plans] the reads: the MCP token and the lack of credentials give 401; another workspace gives 404 without calling the core', async () => {
    const { app, listPlans, getPlan, approvePlan } = create();

    for (const url of [LIST_URL(), PLAN_URL()]) {
      const mcp = await app.request(url, { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });
      const none = await app.request(url);
      expect([mcp.status, none.status]).toEqual([401, 401]);
    }
    for (const response of [
      await app.request(LIST_URL(OTHER_WORKSPACE_ID), { headers: BEARER }),
      await app.request(PLAN_URL(OTHER_WORKSPACE_ID), { headers: BEARER }),
      await app.request(`${PLAN_URL(OTHER_WORKSPACE_ID)}/approve`, post(HEADERS)),
    ]) {
      expect(response.status).toBe(404);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'workspace' });
    }
    expect(listPlans).not.toHaveBeenCalled();
    expect(getPlan).not.toHaveBeenCalled();
    expect(approvePlan).not.toHaveBeenCalled();
  });
});
