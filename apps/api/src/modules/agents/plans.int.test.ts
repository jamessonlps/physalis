import { ErrorResponse, ListPlansOutput, PlanDecisionResponse, PlanOutput, TaskOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createList, grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type AgentGrant, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-19T15:00:00.000Z'));

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let sessionToken: string;
let aurora: SeededWorkspace;
let grant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  sessionToken = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(app, sessionToken);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  grant = await grantAgentSession(testDb.db, { ctx: { workspaceId: aurora.id, actorId: aurora.userActorId }, agentActorId: aurora.agentActorId, now: clock.now() });
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string) => `/workspaces/${workspaceId}`;
const nextKey = () => `plan-${randomUUID()}`;

function decide(planId: string, action: 'approve' | 'reject', key: string, token: string = sessionToken): Promise<Response> {
  return Promise.resolve(app.request(`${base(aurora.id)}/plans/${planId}/${action}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key } }));
}

async function createTask(listId: string, title: string): Promise<TaskOutput> {
  const response = await api.post(`${base(aurora.id)}/tasks`, nextKey(), { listId, title });
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

const read = async (task: string) => TaskOutput.parse(await (await api.get(`${base(aurora.id)}/tasks/${task}`)).json());

describe('[api:plans-end-to-end] the plans over HTTP with the real core', () => {
  it('[api:plans-end-to-end] the plan proposed by the core appears in the list and in the read; the approval applies and repeats with Idempotency-Replayed; the refusal; the conflict; the MCP token does not open', async () => {
    const { list } = await createList(testDb.db, { workspaceId: aurora.id, spaceId: aurora.spaceIds[0], name: 'List of the plans' });
    const archived = await createTask(list.id, 'Will be archived');
    const kept = await createTask(list.id, 'Stays');
    const changed = await createTask(list.id, 'Changes later');
    const propose = async (title: string, taskId: string) =>
      (await core.proposePlan(grant.ctx, { kind: 'bulk_update', title, taskIds: [taskId], changes: { priority: 'high' } }, nextKey(), clock.now())).response;
    const toApprove = (await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive', taskIds: [archived.id] }, nextKey(), clock.now())).response;
    const toReject = await propose('Raise the priority', kept.id);
    const toConflict = await propose('Raise another', changed.id);

    const listed = await api.get(`${base(aurora.id)}/plans?state=pending`);
    expect(listed.status).toBe(200);
    const page = ListPlansOutput.parse(await listed.json());
    expect(page.items.map((plan) => plan.id)).toEqual([toConflict.id, toReject.id, toApprove.id]);
    expect(page.pendingCount).toBe(3);
    const single = await api.get(`${base(aurora.id)}/plans/${toApprove.id}`);
    expect(PlanOutput.parse(await single.json())).toEqual(toApprove);

    const approved = await decide(toApprove.id, 'approve', 'approve-http');
    const replay = await decide(toApprove.id, 'approve', 'approve-http');
    expect(approved.status).toBe(200);
    expect(approved.headers.get('Idempotency-Replayed')).toBeNull();
    const decision = PlanDecisionResponse.parse(await approved.json());
    expect(decision).toMatchObject({ changed: true, plan: { state: 'applied', decidedByActorId: aurora.userActorId, outcome: { kind: 'applied', operations: 1, tasks: 1 } } });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(PlanDecisionResponse.parse(await replay.json())).toEqual(decision);
    expect((await read(archived.id)).archivedAt).not.toBeNull();

    const rejected = await decide(toReject.id, 'reject', nextKey());
    expect(PlanDecisionResponse.parse(await rejected.json())).toMatchObject({ changed: true, plan: { state: 'rejected' } });
    expect(await read(kept.id)).toMatchObject({ priority: null, revision: 1 });

    const edited = await api.patch(`${base(aurora.id)}/tasks/${changed.id}`, nextKey(), { expectedRevision: 1, changes: { priority: 'urgent' } });
    expect(edited.status).toBe(200);
    const conflicted = PlanDecisionResponse.parse(await (await decide(toConflict.id, 'approve', nextKey())).json());
    expect(conflicted.plan).toMatchObject({ state: 'conflict', outcome: { kind: 'conflict', tasks: [{ taskId: changed.id, expectedRevision: 1, currentRevision: 2 }] } });
    expect((await read(changed.id)).priority).toBe('urgent');

    const missing = await decide(randomUUID(), 'approve', nextKey());
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'plan' });
    const again = await decide(toReject.id, 'approve', nextKey());
    expect(PlanDecisionResponse.parse(await again.json())).toMatchObject({ changed: false, plan: { state: 'rejected' } });

    const byToken = await app.request(`${base(aurora.id)}/plans`, { headers: { Authorization: `Bearer ${grant.token}` } });
    const approveByToken = await decide(toConflict.id, 'approve', nextKey(), grant.token);
    expect([byToken.status, approveByToken.status]).toEqual([401, 401]);
    expect((await core.getPlan(grant.ctx, toConflict.id, clock.now())).state).toBe('conflict');
  });
});
