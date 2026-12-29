import type { CreateFieldInput, FieldDef, PlanOutput, ProposePlanInput, Recurrence, TaskOutput } from '@physalis/contracts';
import { activity, connections, idempotencyKeys, items, lists, mutationPlans, spaces, statuses } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createAgentActor,
  createCoreFixture,
  createList,
  createSpace,
  createTag,
  createTaskViaCore,
  endSession,
  grantAgentSession,
  revokeToken,
  holdLock,
  openTestDb,
  sessionUsage,
  taskState,
  waitFor,
  waitingSessions,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const NOW = new Date('2026-11-19T15:00:00.000Z');
const SOON = new Date('2026-11-19T15:05:00.000Z');
const EXPIRY = new Date('2026-11-19T15:15:00.000Z');
const LATE = new Date('2026-11-19T15:16:00.000Z');
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const key = () => randomUUID();
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_plan_failure (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_fail_plan() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'archive_task' AND EXISTS (SELECT 1 FROM test_plan_failure WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure caused in the middle of applying' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_plan_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_plan();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the plans');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

function task(title = 'Task of the plan', overrides: Record<string, unknown> = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

function agent(input: Partial<AgentGrantInput> = {}) {
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW, ...input });
}

type AgentCtx = Awaited<ReturnType<typeof agent>>['ctx'];

async function propose(ctx: AgentCtx, input: ProposePlanInput, idempotencyKey: string = key(), now: Date = NOW): Promise<PlanOutput> {
  return (await core.proposePlan(ctx, input, idempotencyKey, now)).response;
}

async function destination(name = 'Destination') {
  return createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name });
}

async function field(name: string, type: CreateFieldInput['type'], options: string[] = []): Promise<FieldDef> {
  const input = { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds: [fx.listId] };
  return (await core.createField(fx.ctx, input, key())).response;
}

async function proposalTraces() {
  const [plans] = await testDb.db.select({ total: count() }).from(mutationPlans).where(eq(mutationPlans.workspaceId, fx.workspaceId));
  const [written] = await testDb.db
    .select({ total: count() })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'propose_plan')));
  const [keys] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'propose_plan')));
  return { plans: plans?.total, activity: written?.total, keys: keys?.total };
}

const NOTHING = { plans: 0, activity: 0, keys: 0 };

async function planRow(planId: string) {
  const [row] = await testDb.db.select().from(mutationPlans).where(eq(mutationPlans.id, planId));
  if (row === undefined) throw new Error('plan not found');
  return row;
}

describe('[core:plan-proposal] the proposal writes the pending plan', () => {
  it('[core:plan-proposal] archiving: operations in id order with the subtasks that go along, labels, hash, 15 min and the activity with the session; the repetition returns the stored one', async () => {
    const parent = await task('Parent');
    await task('Child', { parentTaskId: parent.id });
    const loose = await task('Loose');
    const { ctx, sessionId } = await agent();
    const idempotencyKey = key();

    const plan = await propose(ctx, { kind: 'archive', title: '  Archive the old ones ', taskIds: [loose.id, parent.id] }, idempotencyKey);

    const expected = [
      { kind: 'archive', taskId: parent.id, expectedRevision: 1, subtaskCount: 1 },
      { kind: 'archive', taskId: loose.id, expectedRevision: 1, subtaskCount: 0 },
    ].sort((a, b) => byId({ id: a.taskId }, { id: b.taskId }));
    expect(plan).toMatchObject({
      title: 'Archive the old ones',
      kind: 'archive',
      session: { id: sessionId, name: 'Test connection' },
      agentActorId: fx.agentActorId,
      createdAt: NOW.toISOString(),
      expiresAt: EXPIRY.toISOString(),
      state: 'pending',
      operations: expected,
      decidedByActorId: null,
      decidedAt: null,
      outcome: null,
    });
    expect(plan.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.labels.tasks).toEqual({ [parent.id]: { ref: parent.ref, title: 'Parent' }, [loose.id]: { ref: loose.ref, title: 'Loose' } });
    const row = await planRow(plan.id);
    expect(row).toMatchObject({ state: 'pending', sessionId, decidedByActorId: null, decidedAt: null, outcome: null, hash: plan.hash });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(15 * 60_000);
    const written = await testDb.db
      .select({ actorId: activity.actorId, itemId: activity.itemId, sessionId: activity.sessionId, after: activity.after })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'propose_plan')));
    expect(written).toEqual([{ actorId: fx.agentActorId, itemId: null, sessionId, after: { planId: plan.id, kind: 'archive', operations: expected } }]);

    const again = await core.proposePlan(ctx, { kind: 'archive', title: 'Archive the old ones', taskIds: [loose.id, parent.id] }, idempotencyKey, SOON);
    expect(again).toEqual({ response: plan, replayed: true });
    expect((await proposalTraces()).plans).toBe(1);
    expect((await sessionUsage(testDb.db, sessionId)).used.propose_plan).toBe(1);
  });

  it('[core:plan-proposal] moving: the destination status is each task\'s group default, the subtask counts along, and the labels store path and status', async () => {
    const target = await destination('Deliveries');
    const folderList = await testDb.db.select({ name: spaces.name }).from(spaces).where(eq(spaces.id, fx.spaceId));
    const parent = await task('Parent', { statusId: fx.statusIds.active });
    const child = await task('Child closed', { parentTaskId: parent.id, statusId: fx.statusIds.closed });
    const other = await task('Other');
    const { ctx } = await agent();

    const plan = await propose(ctx, { kind: 'move', title: 'Move to Deliveries', taskIds: [parent.id, other.id], toListId: target.list.id });

    const operations = [
      { kind: 'move', taskId: parent.id, expectedRevision: 1, subtaskCount: 1, fromListId: fx.listId, toListId: target.list.id, fromStatusId: fx.statusIds.active, toStatusId: target.active.id },
      { kind: 'move', taskId: other.id, expectedRevision: 1, subtaskCount: 0, fromListId: fx.listId, toListId: target.list.id, fromStatusId: fx.statusIds.notStarted, toStatusId: target.notStarted.id },
    ].sort((a, b) => byId({ id: a.taskId }, { id: b.taskId }));
    expect(plan.operations).toEqual(operations);
    const space = folderList[0]?.name;
    expect(plan.labels.lists).toEqual({ [fx.listId]: `${String(space)} › Test list`, [target.list.id]: `${String(space)} › Deliveries` });
    expect(Object.keys(plan.labels.statuses).sort()).toEqual([fx.statusIds.active, fx.statusIds.notStarted, target.active.id, target.notStarted.id].sort());
    expect(Object.entries(plan.labels.statuses)).toContainEqual([target.active.id, target.active.name]);

    const both = await propose(ctx, { kind: 'move', title: 'Parent and child', taskIds: [child.id, parent.id], toListId: target.list.id });
    expect(new Map(both.operations.map((operation) => [operation.taskId, operation]))).toEqual(
      new Map([
        [parent.id, expect.objectContaining({ subtaskCount: 0, toStatusId: target.active.id })],
        [child.id, expect.objectContaining({ subtaskCount: 0, toStatusId: target.closed.id })],
      ]),
    );
  });

  it('[core:plan-proposal] batch change: each task carries only what changes in it and the values from before, with status labels, assignee, tags, fields and options', async () => {
    const tagA = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Urgent' });
    const tagB = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Client' });
    const stage = await field('Stage', 'dropdown', ['Briefing', 'Delivery']);
    const delivery = stage.options[1];
    if (delivery === undefined) throw new Error('option missing');
    const first = await task('First', { priority: 'high' });
    const second = await task('Second');
    await core.setTaskTags(fx.ctx, second.id, { tagIds: [tagA.id] }, key());
    const { ctx } = await agent();

    const plan = await propose(ctx, {
      kind: 'bulk_update',
      title: 'Prepare delivery',
      taskIds: [first.id, second.id],
      changes: { priority: 'high', assigneeActorId: fx.actorId, addTagIds: [tagA.id, tagB.id], fields: [{ fieldId: stage.id, value: delivery.id }] },
    });

    const byTask = new Map(plan.operations.map((operation) => [operation.taskId, operation]));
    expect(byTask.get(first.id)).toEqual({
      kind: 'update',
      taskId: first.id,
      expectedRevision: 1,
      changes: { assigneeActorId: fx.actorId, addTagIds: [tagA.id, tagB.id], fields: [{ fieldId: stage.id, value: delivery.id }] },
      before: { assigneeActorId: null, tagIds: [], fields: { [stage.id]: null } },
    });
    expect(byTask.get(second.id)).toEqual({
      kind: 'update',
      taskId: second.id,
      expectedRevision: 1,
      changes: { priority: 'high', assigneeActorId: fx.actorId, addTagIds: [tagB.id], fields: [{ fieldId: stage.id, value: delivery.id }] },
      before: { priority: null, assigneeActorId: null, tagIds: [tagA.id], fields: { [stage.id]: null } },
    });
    expect(plan.labels.tags).toEqual({ [tagA.id]: 'Urgent', [tagB.id]: 'Client' });
    expect(plan.labels.fields).toEqual({ [stage.id]: 'Stage' });
    expect(plan.labels.options).toEqual({ [delivery.id]: 'Delivery' });
    expect(Object.keys(plan.labels.actors)).toEqual([fx.actorId]);
    expect(plan.labels.lists).toEqual({});
  });
});

describe('[core:plan-proposal-refusals] the proposal\'s refusals do not write nor debit', () => {
  it('[core:plan-proposal-refusals] the person is forbidden; a revoked or expired connection and one without tasks:write too', async () => {
    const one = await task('One item');
    const input: ProposePlanInput = { kind: 'archive', title: 'Archive', taskIds: [one.id] };
    expect(await domainErrorOf(core.proposePlan(fx.ctx, input, key(), NOW))).toEqual({ kind: 'forbidden' });

    const revoked = await agent();
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, revoked.tokenId));
    expect(await domainErrorOf(core.proposePlan(revoked.ctx, input, key(), SOON))).toEqual({ kind: 'forbidden' });

    const expiring = await agent();
    await testDb.db.update(connections).set({ expiresAt: new Date(NOW.getTime() + 15 * 60_000) }).where(eq(connections.id, expiring.tokenId));
    expect(await domainErrorOf(core.proposePlan(expiring.ctx, input, key(), new Date(NOW.getTime() + 16 * 60_000)))).toEqual({ kind: 'forbidden' });

    const narrow = await agent({ scopes: ['docs:write'] });
    expect(await domainErrorOf(core.proposePlan(narrow.ctx, input, key(), NOW))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
    expect(await proposalTraces()).toEqual(NOTHING);
    expect((await sessionUsage(testDb.db, narrow.sessionId)).used.propose_plan).toBe(0);
  });

  it('[core:plan-proposal-refusals] a task or destination that does not exist, archived, repeated, already in the destination, and a group with no default', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    const target = await destination();
    const closedList = await destination('Archived one');
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, closedList.list.id));
    const noDefault = await destination('No default');
    await testDb.db.update(statuses).set({ isDefault: false }).where(eq(statuses.id, noDefault.active.id));
    const active = await task('In progress', { statusId: fx.statusIds.active });
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId });
    const { ctx, sessionId } = await agent();

    const refused = (input: ProposePlanInput) => domainErrorOf(core.proposePlan(ctx, input, key(), NOW));
    expect(await refused({ kind: 'archive', title: 'A', taskIds: [one.id, randomUUID()] })).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await refused({ kind: 'archive', title: 'A', taskIds: [foreign.id] })).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await refused({ kind: 'move', title: 'M', taskIds: [one.id], toListId: randomUUID() })).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await refused({ kind: 'move', title: 'M', taskIds: [one.id], toListId: closedList.list.id })).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await refused({ kind: 'move', title: 'M', taskIds: [one.id], toListId: other.listId })).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await refused({ kind: 'archive', title: 'A', taskIds: [one.id, archived.id] })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 1], code: 'task_archived' }],
    });
    expect(await refused({ kind: 'archive', title: 'A', taskIds: [one.id, two.id, one.id] })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 2], code: 'duplicate_task' }],
    });
    expect(await refused({ kind: 'move', title: 'M', taskIds: [one.id], toListId: fx.listId })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 0], code: 'same_list' }],
    });
    expect(await refused({ kind: 'move', title: 'M', taskIds: [one.id, active.id], toListId: noDefault.list.id })).toEqual({
      kind: 'validation',
      issues: [{ path: ['toListId'], code: 'status_mapping' }],
    });
    expect((await sessionUsage(testDb.db, sessionId)).used.propose_plan).toBe(0);
    expect(target.list.id).not.toBe(fx.listId);
    expect(await proposalTraces()).toEqual(NOTHING);
  });

  it('[core:plan-proposal-refusals] batch change: different lists, start after the due date and no effect, at the task\'s index', async () => {
    const one = await task('One item', { dueDate: '2026-11-20' });
    const late = await task('Due before', { dueDate: '2026-11-10' });
    const high = await task('Already high', { priority: 'high' });
    const elsewhere = await destination('Another list');
    const away = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: elsewhere.list.id });
    const { ctx, sessionId } = await agent();
    const refused = (input: ProposePlanInput) => domainErrorOf(core.proposePlan(ctx, input, key(), NOW));

    expect(await refused({ kind: 'bulk_update', title: 'L', taskIds: [one.id, away.id], changes: { priority: 'normal' } })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds'], code: 'tasks_in_different_lists' }],
    });
    expect(await refused({ kind: 'bulk_update', title: 'L', taskIds: [one.id, late.id], changes: { startDate: '2026-11-15' } })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 1], code: 'start_after_due' }],
    });
    expect(await refused({ kind: 'bulk_update', title: 'L', taskIds: [one.id, high.id], changes: { priority: 'high' } })).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 1], code: 'plan_no_effect' }],
    });
    expect(await refused({ kind: 'bulk_update', title: 'L', taskIds: [one.id], changes: { statusId: elsewhere.active.id } })).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'statusId'], code: 'status_outside_list' }],
    });
    expect(await refused({ kind: 'bulk_update', title: 'L', taskIds: [one.id], changes: {} })).toEqual({ kind: 'validation', issues: [{ path: ['changes'], code: 'empty_changes' }] });
    expect(await proposalTraces()).toEqual(NOTHING);
    expect((await sessionUsage(testDb.db, sessionId)).used.propose_plan).toBe(0);
  });
});

describe('[core:plan-outside-root] the places of the connection and the local_only space', () => {
  it('[core:plan-outside-root] a task or a destination outside the places is the not_found of one that does not exist; a task or destination in a local_only space is forbidden, without writing', async () => {
    const inside = await task('Inside');
    const otherList = await destination('Outside');
    const outside = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id });
    const scoped = await agent({ root: { kind: 'list', id: fx.listId } });
    expect(await domainErrorOf(core.proposePlan(scoped.ctx, { kind: 'archive', title: 'A', taskIds: [inside.id, outside.id] }, key(), NOW))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });
    expect(await domainErrorOf(core.proposePlan(scoped.ctx, { kind: 'move', title: 'M', taskIds: [inside.id], toListId: otherList.list.id }, key(), NOW))).toEqual({
      kind: 'not_found',
      resource: 'list',
    });

    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private' });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, privateSpace.id));
    const privateList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id });
    const hidden = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: privateList.list.id });
    const open = await agent();
    expect(await domainErrorOf(core.proposePlan(open.ctx, { kind: 'archive', title: 'A', taskIds: [inside.id, hidden.id] }, key(), NOW))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.proposePlan(open.ctx, { kind: 'move', title: 'M', taskIds: [inside.id], toListId: privateList.list.id }, key(), NOW))).toEqual({
      kind: 'forbidden',
    });
    expect(await proposalTraces()).toEqual(NOTHING);
    for (const sessionId of [scoped.sessionId, open.sessionId]) expect((await sessionUsage(testDb.db, sessionId)).used.propose_plan).toBe(0);
  });
});

describe('[core:plan-read] reading the plans', () => {
  it('[core:plan-read] the person lists newest to oldest, filters by effective state, paginates with the cursor and counts the valid pending ones', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const three = await task('Three');
    const { ctx } = await agent();
    const old = await propose(ctx, { kind: 'archive', title: 'Old', taskIds: [one.id] }, key(), new Date(NOW.getTime() - 20 * 60_000));
    const middle = await propose(ctx, { kind: 'archive', title: 'Middle', taskIds: [two.id] }, key(), new Date(NOW.getTime() - 60_000));
    const fresh = await propose(ctx, { kind: 'archive', title: 'New', taskIds: [three.id] }, key(), NOW);
    await core.rejectPlan(fx.ctx, middle.id, key(), NOW);

    const all = await core.listPlans(fx.ctx, {}, SOON);
    expect(all.items.map((plan) => [plan.title, plan.state])).toEqual([
      ['New', 'pending'],
      ['Middle', 'rejected'],
      ['Old', 'expired'],
    ]);
    expect(all).toMatchObject({ nextCursor: null, pendingCount: 1 });
    expect((await core.listPlans(fx.ctx, { state: 'pending' }, SOON)).items.map((plan) => plan.id)).toEqual([fresh.id]);
    expect((await core.listPlans(fx.ctx, { state: 'expired' }, SOON)).items.map((plan) => plan.id)).toEqual([old.id]);
    expect((await core.listPlans(fx.ctx, { state: 'rejected' }, SOON)).items.map((plan) => plan.id)).toEqual([middle.id]);
    expect(await core.listPlans(fx.ctx, { state: 'pending' }, LATE)).toMatchObject({ items: [], pendingCount: 0 });

    const first = await core.listPlans(fx.ctx, { limit: 2 }, SOON);
    expect(first.items.map((plan) => plan.id)).toEqual([fresh.id, middle.id]);
    const second = await core.listPlans(fx.ctx, { limit: 2, cursor: first.nextCursor }, SOON);
    expect(second).toMatchObject({ nextCursor: null });
    expect(second.items.map((plan) => plan.id)).toEqual([old.id]);
    expect(await domainErrorOf(core.listPlans(fx.ctx, { state: 'pending', cursor: first.nextCursor }, SOON))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });

    expect(await core.getPlan(fx.ctx, fresh.id, SOON)).toEqual(fresh);
    expect((await core.getPlan(fx.ctx, fresh.id, LATE)).state).toBe('expired');
    expect((await planRow(fresh.id)).state).toBe('pending');
  });

  it('[core:plan-read] the agent reads only its own and none with a target today in a local_only space; another workspace is not_found', async () => {
    const one = await task('One item');
    const mine = await agent();
    const plan = await propose(mine.ctx, { kind: 'archive', title: 'Mine', taskIds: [one.id] });
    const stranger = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' });
    const theirs = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: stranger.id, now: NOW });

    expect(await core.getPlan(mine.ctx, plan.id, SOON)).toEqual(plan);
    expect(await domainErrorOf(core.getPlan(theirs.ctx, plan.id, SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
    expect((await core.listPlans(mine.ctx, {}, SOON)).items.map((item) => item.id)).toEqual([plan.id]);
    expect(await core.listPlans(theirs.ctx, {}, SOON)).toEqual({ items: [], nextCursor: null, pendingCount: 0 });

    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));
    expect(await domainErrorOf(core.getPlan(mine.ctx, plan.id, SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
    expect((await core.listPlans(mine.ctx, {}, SOON)).items).toEqual([]);
    expect((await core.getPlan(fx.ctx, plan.id, SOON)).id).toBe(plan.id);

    const other = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.getPlan(other.ctx, plan.id, SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
    expect(await domainErrorOf(core.approvePlan(other.ctx, plan.id, key(), SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
    expect(await domainErrorOf(core.getPlan(fx.ctx, randomUUID(), SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
    expect(await domainErrorOf(core.getPlan(fx.ctx, 'PLAN-1', SOON))).toEqual({ kind: 'validation', issues: [{ path: ['planId'], code: 'invalid_format' }] });
    expect((await core.listPlans(other.ctx, {}, SOON)).items).toEqual([]);
  });
});

describe('[core:plan-expires] the expiry checked', () => {
  it('[core:plan-expires] after 15 min the reading shows expired without writing; approving and rejecting write expired and apply nothing', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const { ctx } = await agent();
    const toApprove = await propose(ctx, { kind: 'archive', title: 'Approve late', taskIds: [one.id] });
    const toReject = await propose(ctx, { kind: 'archive', title: 'Decline late', taskIds: [two.id] });

    expect((await core.getPlan(fx.ctx, toApprove.id, EXPIRY)).state).toBe('expired');
    expect(await planRow(toApprove.id)).toMatchObject({ state: 'pending', decidedAt: null });

    const approved = await core.approvePlan(fx.ctx, toApprove.id, key(), EXPIRY);
    expect(approved.response).toMatchObject({ changed: true, plan: { state: 'expired', decidedByActorId: fx.actorId, decidedAt: EXPIRY.toISOString(), outcome: null } });
    const rejected = await core.rejectPlan(fx.ctx, toReject.id, key(), LATE);
    expect(rejected.response).toMatchObject({ changed: true, plan: { state: 'expired', decidedByActorId: fx.actorId, outcome: null } });
    expect(await planRow(toApprove.id)).toMatchObject({ state: 'expired', decidedByActorId: fx.actorId });
    for (const item of [one, two]) expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ revision: 1, archivedAt: null });

    const again = await core.approvePlan(fx.ctx, toApprove.id, key(), LATE);
    expect(again.response).toMatchObject({ changed: false, plan: { state: 'expired' } });
  });
});

describe('[core:plan-approved] the approval applies the same way as the person\'s routes', () => {
  it('[core:plan-approved] archiving carries the subtasks; the outcome counts the operations and the tasks', async () => {
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskId: parent.id });
    const loose = await task('Loose');
    const { ctx, sessionId } = await agent();
    const plan = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [parent.id, loose.id] });

    const { response, replayed } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(replayed).toBe(false);
    expect(response).toMatchObject({
      changed: true,
      plan: { state: 'applied', decidedByActorId: fx.actorId, decidedAt: SOON.toISOString(), outcome: { kind: 'applied', operations: 2, tasks: 3, spawnedRefs: [] } },
    });
    for (const item of [parent, child, loose]) expect((await taskState(testDb.db, fx.workspaceId, item.id)).archivedAt).not.toBeNull();
    const archived = await testDb.db
      .select({ actorId: activity.actorId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'archive_task')));
    expect(archived).toEqual([1, 2, 3].map(() => ({ actorId: fx.actorId, sessionId })));
    const decided = await testDb.db
      .select({ actorId: activity.actorId, itemId: activity.itemId, before: activity.before, after: activity.after, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'approve_plan')));
    expect(decided).toEqual([{ actorId: fx.actorId, itemId: null, before: { state: 'pending' }, after: { planId: plan.id, state: 'applied' }, sessionId }]);
  });

  it('[core:plan-approved] moving uses the calculated status and carries the subtasks with their group\'s default status', async () => {
    const target = await destination('Deliveries');
    const parent = await task('Parent', { statusId: fx.statusIds.active });
    const child = await task('Child', { parentTaskId: parent.id, statusId: fx.statusIds.closed });
    const { ctx, sessionId } = await agent();
    const plan = await propose(ctx, { kind: 'move', title: 'Move', taskIds: [parent.id], toListId: target.list.id });

    const { response } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(response.plan.outcome).toEqual({ kind: 'applied', operations: 1, tasks: 2, spawnedRefs: [] });
    expect(await taskState(testDb.db, fx.workspaceId, parent.id)).toMatchObject({ listId: target.list.id, statusId: target.active.id, revision: 2 });
    expect(await taskState(testDb.db, fx.workspaceId, child.id)).toMatchObject({ listId: target.list.id, statusId: target.closed.id, parentTaskId: parent.id });
    const moved = await activityOf(testDb.db, fx.workspaceId, parent.id);
    expect(moved.at(-1)).toMatchObject({ actorId: fx.actorId, operation: 'move_tasks' });
    const sessions = await testDb.db
      .select({ sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'move_tasks')));
    expect(sessions).toEqual([{ sessionId }, { sessionId }]);
  });

  it('[core:plan-approved] batch change applies core, tags, fields and the recurring task\'s occurrence; the tag added through another path later stays', async () => {
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Reviewed' });
    const extra = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Extra' });
    const client = await field('Client', 'text');
    const recurring = await task('Recurring', { dueDate: '2026-11-20' });
    const plain = await task('Simple');
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
    const recurringNow = await core.getTask(fx.ctx, recurring.id);
    const { ctx, sessionId } = await agent();
    const plan = await propose(ctx, {
      kind: 'bulk_update',
      title: 'Close',
      taskIds: [recurring.id, plain.id],
      changes: { statusId: fx.statusIds.closed, addTagIds: [tag.id], fields: [{ fieldId: client.id, value: 'ACME' }] },
    });
    expect(plan.operations.find((operation) => operation.taskId === recurring.id)?.expectedRevision).toBe(recurringNow.revision);
    await core.setTaskTags(fx.ctx, plain.id, { tagIds: [extra.id] }, key());

    const { response } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(response.plan.state).toBe('applied');
    const outcome = response.plan.outcome;
    if (outcome?.kind !== 'applied') throw new Error('should apply');
    expect(outcome).toMatchObject({ operations: 2, tasks: 2 });
    expect(outcome.spawnedRefs).toHaveLength(1);
    for (const item of [recurring, plain]) expect((await taskState(testDb.db, fx.workspaceId, item.id)).statusId).toBe(fx.statusIds.closed);
    expect((await core.listTaskTags(fx.ctx, plain.id)).items.map((item) => item.id)).toEqual([extra.id, tag.id]);
    expect((await core.listTaskFields(fx.ctx, recurring.id)).fields).toEqual({ [client.id]: 'ACME' });
    const written = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, sessionId)));
    const applied = written.filter((row) => row.operation !== 'propose_plan');
    expect(applied.map((row) => row.operation)).toEqual(expect.arrayContaining(['bulk_update_tasks', 'spawn_occurrence', 'approve_plan']));
    expect(applied.filter((row) => row.operation === 'bulk_update_tasks')).toHaveLength(2);
    for (const row of applied) expect(row.actorId).toBe(fx.actorId);
  });
});

describe('[core:plan-conflict-applies-nothing] the conflict applies nothing', () => {
  it('[core:plan-conflict-applies-nothing] a task changed or archived after the proposal becomes a conflict with author and time, and no operation is applied', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const three = await task('Three');
    const { ctx } = await agent();
    const plan = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id, two.id, three.id] });
    await core.updateTask(fx.ctx, { taskId: two.id, expectedRevision: 1, changes: { priority: 'urgent' } }, key(), NOW);
    await archiveTask(testDb.db, three.id);
    const changed = await core.getTask(fx.ctx, two.id);

    const { response } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(response.plan.state).toBe('conflict');
    expect(response.plan.outcome).toEqual({
      kind: 'conflict',
      tasks: [
        { taskId: two.id, expectedRevision: 1, currentRevision: 2, archived: false, actorId: fx.actorId, at: changed.updatedAt },
        { taskId: three.id, expectedRevision: 1, currentRevision: 1, archived: true, actorId: fx.actorId, at: three.updatedAt },
      ].sort((a, b) => byId({ id: a.taskId }, { id: b.taskId })),
    });
    expect(await taskState(testDb.db, fx.workspaceId, one.id)).toMatchObject({ revision: 1, archivedAt: null });
    expect((await taskState(testDb.db, fx.workspaceId, two.id)).archivedAt).toBeNull();
    const archives = await testDb.db.select({ total: count() }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'archive_task')));
    expect(archives[0]?.total).toBe(0);
  });

  it('[core:plan-conflict-applies-nothing] the task that vanished is a conflict with no revision and no author', async () => {
    const one = await task('One item');
    const gone = await task('Some');
    const { ctx } = await agent();
    const plan = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id, gone.id] });
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, gone.id));

    const { response } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(response.plan.outcome).toEqual({
      kind: 'conflict',
      tasks: [{ taskId: gone.id, expectedRevision: 1, currentRevision: null, archived: false, actorId: null, at: null }],
    });
    expect((await taskState(testDb.db, fx.workspaceId, one.id)).archivedAt).toBeNull();
  });

  it('[core:plan-conflict-applies-nothing] a concurrent update_task that writes before the application becomes a conflict; nothing from the plan is applied', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const { ctx } = await agent();
    const plan = await propose(ctx, { kind: 'bulk_update', title: 'Priority', taskIds: [one.id, two.id], changes: { priority: 'normal' } });
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`positions:${fx.workspaceId}:${fx.listId}`}::text, 0))`));
    const approval = core.approvePlan(fx.ctx, plan.id, key(), SOON);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= 1, { timeoutMs: 15_000, description: 'the approval to wait for the positions lock' });
    const update = await core.updateTask(fx.ctx, { taskId: two.id, expectedRevision: 1, changes: { priority: 'urgent' } }, key(), NOW);
    await held.release();

    const { response } = await approval;
    expect(response.plan.state).toBe('conflict');
    expect(response.plan.outcome).toMatchObject({ kind: 'conflict', tasks: [{ taskId: two.id, currentRevision: 2, actorId: fx.actorId }] });
    expect(update.replayed).toBe(false);
    expect(await taskState(testDb.db, fx.workspaceId, one.id)).toMatchObject({ priority: null, revision: 1 });
    expect((await taskState(testDb.db, fx.workspaceId, two.id)).priority).toBe('urgent');
  });
});

describe('[core:plan-failure-applies-nothing] the failure applies nothing', () => {
  it('[core:plan-failure-applies-nothing] a removed destination status and an archived destination list become failed with the code, with nothing applied', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const target = await destination('Some o status');
    const archivedTarget = await destination('Will be archived');
    const { ctx } = await agent();
    const lostStatus = await propose(ctx, { kind: 'move', title: 'Move', taskIds: [one.id], toListId: target.list.id });
    const lostList = await propose(ctx, { kind: 'move', title: 'Move', taskIds: [two.id], toListId: archivedTarget.list.id });
    await testDb.db.delete(statuses).where(eq(statuses.id, target.notStarted.id));
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, archivedTarget.list.id));

    expect((await core.approvePlan(fx.ctx, lostStatus.id, key(), SOON)).response.plan).toMatchObject({ state: 'failed', outcome: { kind: 'failed', code: 'status_outside_list' } });
    expect((await core.approvePlan(fx.ctx, lostList.id, key(), SOON)).response.plan).toMatchObject({ state: 'failed', outcome: { kind: 'failed', code: 'list_not_found' } });
    for (const item of [one, two]) expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ listId: fx.listId, revision: 1 });
  });

  it('[core:plan-failure-applies-nothing] a field deactivated between the proposal and the approval becomes failed, with no core nor tag applied', async () => {
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const client = await field('Client', 'text');
    const one = await task('One item');
    const { ctx } = await agent();
    const plan = await propose(ctx, {
      kind: 'bulk_update',
      title: 'Client',
      taskIds: [one.id],
      changes: { priority: 'high', addTagIds: [tag.id], fields: [{ fieldId: client.id, value: 'ACME' }] },
    });
    await testDb.pool.query(`DELETE FROM field_lists WHERE field_id = $1`, [client.id]);

    const { response } = await core.approvePlan(fx.ctx, plan.id, key(), SOON);

    expect(response.plan).toMatchObject({ state: 'failed', outcome: { kind: 'failed', code: 'field_not_active' } });
    expect(await taskState(testDb.db, fx.workspaceId, one.id)).toMatchObject({ priority: null, revision: 1 });
    expect((await core.listTaskTags(fx.ctx, one.id)).items).toEqual([]);
  });
});

describe('[core:plan-failure-applies-nothing] an error that is not a domain error', () => {
  it('[core:plan-failure-applies-nothing] a database failure in the middle of the application brings the whole transaction down: nothing applied, plan pending and key free', async () => {
    const one = await task('One item');
    const { ctx } = await agent();
    const plan = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id] });
    await testDb.pool.query('INSERT INTO test_plan_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);
    const idempotencyKey = key();

    const failure = await core.approvePlan(fx.ctx, plan.id, idempotencyKey, SOON).catch((error: unknown) => error);
    await testDb.pool.query('DELETE FROM test_plan_failure WHERE workspace_id = $1', [fx.workspaceId]);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure).toMatchObject({ code: 'P0001' });
    expect(await planRow(plan.id)).toMatchObject({ state: 'pending', decidedAt: null, decidedByActorId: null, outcome: null });
    expect((await taskState(testDb.db, fx.workspaceId, one.id)).archivedAt).toBeNull();
    expect((await core.approvePlan(fx.ctx, plan.id, idempotencyKey, SOON)).response.plan.state).toBe('applied');
  });
});

describe('[core:plan-double-approval] decisions at the same time', () => {
  it('[core:plan-double-approval] two approvals, and approving against rejecting: only one changes the state, each task changes once, with no database error', async () => {
    const tasksToMove = await Promise.all([task('One item'), task('Two'), task('Three')]);
    const target = await destination();
    const { ctx } = await agent();
    const plan = await propose(ctx, { kind: 'move', title: 'Move', taskIds: tasksToMove.map((item) => item.id), toListId: target.list.id });

    const results = await Promise.all([core.approvePlan(fx.ctx, plan.id, key(), SOON), core.approvePlan(fx.ctx, plan.id, key(), SOON)]);

    expect(results.map((result) => result.response.changed).sort()).toEqual([false, true]);
    for (const result of results) expect(result.response.plan.state).toBe('applied');
    for (const item of tasksToMove) expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ revision: 2, listId: target.list.id });

    const other = await task('Four');
    const contested = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [other.id] });
    const [approved, rejected] = await Promise.all([core.approvePlan(fx.ctx, contested.id, key(), SOON), core.rejectPlan(fx.ctx, contested.id, key(), SOON)]);
    expect([approved.response.changed, rejected.response.changed].filter(Boolean)).toHaveLength(1);
    expect(approved.response.plan.state).toBe(rejected.response.plan.state);
    const finalState = approved.response.plan.state;
    expect((await taskState(testDb.db, fx.workspaceId, other.id)).revision).toBe(finalState === 'applied' ? 2 : 1);
  });
});

describe('[core:plan-actor-and-session] who decides', () => {
  it('[core:plan-actor-and-session] the agent that tries to approve or reject is forbidden; an ended period and a revoked connection do not stop the person', async () => {
    const one = await task('One item');
    const two = await task('Two');
    const grant = await agent();
    const plan = await propose(grant.ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id] });
    const other = await propose(grant.ctx, { kind: 'archive', title: 'Archive another', taskIds: [two.id] });
    expect(await domainErrorOf(core.approvePlan(grant.ctx, plan.id, key(), SOON))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.rejectPlan(grant.ctx, plan.id, key(), SOON))).toEqual({ kind: 'forbidden' });
    await endSession(core, fx.ctx, grant.sessionId, NOW);
    await revokeToken(core, fx.ctx, grant.tokenId, NOW);

    expect((await core.approvePlan(fx.ctx, plan.id, key(), SOON)).response.plan.state).toBe('applied');
    expect((await core.rejectPlan(fx.ctx, other.id, key(), SOON)).response.plan.state).toBe('rejected');
  });
});

describe('[core:plan-refused] rejecting', () => {
  it('[core:plan-refused] rejecting only changes the valid pending one, applies nothing, and the key\'s repetition returns the stored one', async () => {
    const one = await task('One item');
    const { ctx, sessionId } = await agent();
    const plan = await propose(ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id] });
    const idempotencyKey = key();

    const first = await core.rejectPlan(fx.ctx, plan.id, idempotencyKey, SOON);
    expect(first).toMatchObject({ replayed: false, response: { changed: true, plan: { state: 'rejected', decidedByActorId: fx.actorId, decidedAt: SOON.toISOString(), outcome: null } } });
    expect(await core.rejectPlan(fx.ctx, plan.id, idempotencyKey, LATE)).toEqual({ response: first.response, replayed: true });
    expect((await core.rejectPlan(fx.ctx, plan.id, key(), LATE)).response).toMatchObject({ changed: false, plan: { state: 'rejected' } });
    expect((await core.approvePlan(fx.ctx, plan.id, key(), LATE)).response).toMatchObject({ changed: false, plan: { state: 'rejected' } });
    expect(await taskState(testDb.db, fx.workspaceId, one.id)).toMatchObject({ revision: 1, archivedAt: null });
    const decided = await testDb.db
      .select({ before: activity.before, after: activity.after, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'reject_plan')));
    expect(decided).toEqual([{ before: { state: 'pending' }, after: { planId: plan.id, state: 'rejected' }, sessionId }]);
    expect(await domainErrorOf(core.rejectPlan(fx.ctx, randomUUID(), key(), SOON))).toEqual({ kind: 'not_found', resource: 'plan' });
  });
});
