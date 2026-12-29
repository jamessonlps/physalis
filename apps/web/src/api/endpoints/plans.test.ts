import { it, expect, describe } from 'vitest';
import { PlanOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchPlansPage, fetchPlan, approvePlan, rejectPlan, fetchPendingPlanCount } from './plans';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLAN_ID = id(1);
const SESSION = id(2);
const ME = id(30);
const ANA = id(31);
const CODEX = id(32);
const LIST_A = id(10);
const LIST_B = id(11);
const TODO = id(20);
const DOING = id(21);
const DONE_B = id(22);
const TASK_1 = id(101);
const TASK_2 = id(102);
const TAG_A = id(40);
const TAG_B = id(41);
const TAG_C = id(42);
const FIELD_TEXT = id(50);
const FIELD_NUMBER = id(51);
const FIELD_DATE = id(52);
const FIELD_OPTION = id(53);
const OPTION = id(60);

const LABELS = {
  tasks: { [TASK_1]: { ref: 'TASK-1', title: 'Paint the living room' }, [TASK_2]: { ref: 'TASK-2', title: 'Replace the floor' } },
  lists: { [LIST_A]: 'Home › Construction › Renovation', [LIST_B]: 'Home › Moving' },
  statuses: { [TODO]: 'To do', [DOING]: 'Doing', [DONE_B]: 'To do' },
  actors: { [ANA]: 'Ana (in the proposal)' },
  tags: { [TAG_A]: 'Urgent', [TAG_B]: 'Home', [TAG_C]: 'External' },
  fields: { [FIELD_TEXT]: 'Note', [FIELD_NUMBER]: 'Cost', [FIELD_DATE]: 'Delivery', [FIELD_OPTION]: 'Supplier' },
  options: { [OPTION]: 'Neighborhood store' },
};

function plan(overrides: Record<string, unknown> = {}): PlanOutput {
  return PlanOutput.parse({
    id: PLAN_ID,
    title: 'Tidy up the renovation',
    kind: 'archive',
    session: { id: SESSION, name: 'Organize the home' },
    agentActorId: CODEX,
    createdAt: '2026-11-19T15:00:00.000Z',
    expiresAt: '2026-11-19T15:15:00.000Z',
    state: 'pending',
    hash: 'a'.repeat(64),
    operations: [{ kind: 'archive', taskId: TASK_1, expectedRevision: 3, subtaskCount: 0 }],
    labels: LABELS,
    decidedByActorId: null,
    decidedAt: null,
    outcome: null,
    ...overrides,
  });
}

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: string | undefined;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'server SECRET', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);

describe('[web-api:plans] the plans on the API', () => {
  it('[web-api:plans] the page goes with the filter, the cursor and the limit; without them, only the limit; the response is validated', async () => {
    const page = { items: [plan()], nextCursor: 'c2', pendingCount: 1 };
    const { api, seen } = scripted(json(page), json(page), json({ items: 'no' }));

    expect(await fetchPlansPage(api, WS)).toEqual({ ...page, items: [plan()] });
    await fetchPlansPage(api, WS, { state: 'pending', cursor: 'c1' }, new AbortController().signal);
    await expect(fetchPlansPage(api, WS, { state: null, cursor: null })).rejects.toMatchObject({ kind: 'invalid-response' });

    expect(seen.map((request) => [request.method, request.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/plans?limit=50`],
      ['GET', `/api/workspaces/${WS}/plans?state=pending&cursor=c1&limit=50`],
      ['GET', `/api/workspaces/${WS}/plans?limit=50`],
    ]);
  });

  it('[web-api:plans] one plan: what disappeared gives null; another error is raised', async () => {
    const { api, seen } = scripted(json(plan()), apiError(404, 'not_found', { resource: 'plan' }), apiError(500, 'internal'));

    expect(await fetchPlan(api, WS, PLAN_ID)).toEqual(plan());
    expect(await fetchPlan(api, WS, PLAN_ID, new AbortController().signal)).toBeNull();
    await expect(fetchPlan(api, WS, PLAN_ID)).rejects.toMatchObject({ kind: 'unavailable', traceId: TRACE });
    expect(seen[0]?.url).toBe(`/api/workspaces/${WS}/plans/${PLAN_ID}`);
  });

  it('[web-api:plans] approve and refuse: POST with no body, one Idempotency-Key per call and the state as it ended up', async () => {
    const applied = plan({ state: 'applied', decidedByActorId: ME, decidedAt: '2026-11-19T15:05:00.000Z', outcome: { kind: 'applied', operations: 1, tasks: 1, spawnedRefs: [] } });
    const rejected = plan({ state: 'rejected', decidedByActorId: ME, decidedAt: '2026-11-19T15:05:00.000Z' });
    const { api, seen } = scripted(json({ plan: applied, changed: true }), json({ plan: rejected, changed: false }));

    expect(await approvePlan(api, WS, PLAN_ID)).toEqual({ ok: true, state: 'applied', changed: true });
    expect(await rejectPlan(api, WS, PLAN_ID)).toEqual({ ok: true, state: 'rejected', changed: false });

    expect(seen.map((request) => [request.method, request.url, request.body])).toEqual([
      ['POST', `/api/workspaces/${WS}/plans/${PLAN_ID}/approve`, undefined],
      ['POST', `/api/workspaces/${WS}/plans/${PLAN_ID}/reject`, undefined],
    ]);
    const [first, second] = seen.map((request) => request.key);
    expect(first).toMatch(/\S/);
    expect(second).toMatch(/\S/);
    expect(first).not.toBe(second);
  });

  it('[web-api:plans] the plan that disappeared is not-found; the rest is failed with the traceId, without server text', async () => {
    const resultOf = async (response: Response) => approvePlan(scripted(response).api, WS, PLAN_ID);

    expect(await resultOf(apiError(404, 'not_found', { resource: 'plan' }))).toEqual({ ok: false, reason: 'not-found' });
    expect(await resultOf(apiError(409, 'conflict', { reason: 'idempotency' }))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await resultOf(apiError(403, 'forbidden'))).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await resultOf(json({ plan: 'no' }))).toEqual({ ok: false, reason: 'failed', traceId: null });
    const broken = { read: () => Promise.reject(new Error('x')), write: () => Promise.reject(new Error('it broke')) };
    expect(await rejectPlan(broken, WS, PLAN_ID)).toEqual({ ok: false, reason: 'failed', traceId: null });
  });
});

describe('[web-api:plans-pending-count] the pending count of the sidebar', () => {
  it('[web-api:plans-pending-count] is a light query: only the pending ones, one page of one, and returns the pendingCount (which holds even with an empty page)', async () => {
    const { api, seen } = scripted(json({ items: [], nextCursor: null, pendingCount: 0 }), json({ items: [plan()], nextCursor: 'c2', pendingCount: 7 }), json({ items: 'no' }));

    expect(await fetchPendingPlanCount(api, WS)).toBe(0);
    expect(await fetchPendingPlanCount(api, WS, new AbortController().signal)).toBe(7);
    await expect(fetchPendingPlanCount(api, WS)).rejects.toMatchObject({ kind: 'invalid-response' });

    expect(seen.map((request) => [request.method, request.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/plans?state=pending&limit=1`],
      ['GET', `/api/workspaces/${WS}/plans?state=pending&limit=1`],
      ['GET', `/api/workspaces/${WS}/plans?state=pending&limit=1`],
    ]);
  });
});
