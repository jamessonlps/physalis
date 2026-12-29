import type { PlanOutput, ProposePlanInput, Recurrence, TaskOutput } from '@physalis/contracts';
import { activity, connections, idempotencyKeys, mutationPlans, spaces, tasks } from '@physalis/db';
import {
  activityOf,
  archiveTask,
  createAgentActor,
  createCoreFixture,
  createList,
  createSpace,
  createTaskViaCore,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type AgentGrantInput,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, count, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const NOW = new Date('2026-12-02T15:00:00.000Z');
const SOON = new Date('2026-12-02T15:05:00.000Z');
const key = () => randomUUID();
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const MISSING_REF = 'TASK-999999';

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for tasks by ref');
});

const task = (title = 'Task', overrides: Record<string, unknown> = {}): Promise<TaskOutput> =>
  createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });

const agent = async (input: Partial<AgentGrantInput> & { fresh?: boolean } = {}) => {
  const { fresh = false, ...grant } = input;
  const agentActorId = fresh ? (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Another agent ${randomUUID()}` })).id : fx.agentActorId;
  return grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId, now: NOW, ...grant });
};
type AgentCtx = Awaited<ReturnType<typeof agent>>['ctx'];

async function outcomeOf<T>(promise: Promise<T>): Promise<{ ok: T } | { error: unknown }> {
  try {
    return { ok: await promise };
  } catch (error) {
    if (error instanceof DomainFailure) return { error: error.error };
    throw error;
  }
}

async function bothWays<T>(target: { id: string; ref: string }, run: (locator: string) => Promise<T>): Promise<{ byId: { ok: T } | { error: unknown }; byRef: { ok: T } | { error: unknown } }> {
  const byId = await outcomeOf(run(target.id));
  const byRef = await outcomeOf(run(target.ref));
  return { byId, byRef };
}

const unknownTask = { id: randomUUID(), ref: MISSING_REF };

const usedOf = async (sessionId: string, operation: 'update_task' | 'create_task' | 'propose_plan' | 'add_comment') => (await sessionUsage(testDb.db, sessionId)).used[operation];

describe('[core:task-locator-in-writes] update_task by id or by ref', () => {
  it('[core:task-locator-in-writes] the ref writes what the id writes (fields, revision, activity with the period), as the agent and as the person', async () => {
    const grant = await agent();
    const byId = await task('By id');
    const byRef = await task('By ref');
    const changes = { priority: 'high', title: 'Brand new title' } as const;

    const withId = await core.updateTask(grant.ctx, { taskId: byId.id, expectedRevision: byId.revision, changes }, key(), NOW);
    const withRef = await core.updateTask(grant.ctx, { taskId: byRef.ref, expectedRevision: byRef.revision, changes }, key(), NOW);

    expect(withRef.replayed).toBe(false);
    expect(withRef.response).toEqual({ ...withId.response, id: byRef.id, ref: byRef.ref });
    expect(withRef.response.revision).toBe(byRef.revision + 1);
    expect(await taskState(testDb.db, fx.workspaceId, byRef.id)).toMatchObject({ title: 'Brand new title', priority: 'high', revision: byRef.revision + 1 });
    const [afterId, afterRef] = [(await activityOf(testDb.db, fx.workspaceId, byId.id)).at(-1), (await activityOf(testDb.db, fx.workspaceId, byRef.id)).at(-1)];
    expect(afterRef).toMatchObject({ operation: 'update_task', actorId: fx.agentActorId, before: { priority: null, title: 'By ref' }, after: afterId?.after, revision: byRef.revision + 1 });
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(2);

    const person = await task('From the person');
    const byPerson = await core.updateTask(fx.ctx, { taskId: person.ref, expectedRevision: person.revision, changes: { priority: 'normal' } }, key());
    expect(byPerson.response).toMatchObject({ id: person.id, ref: person.ref, revision: person.revision + 1 });
  });

  it('[core:task-locator-in-writes] the ref of a recurring task closed by update_task spawns the next occurrence, as the id does', async () => {
    const grant = await agent();
    const recurring = await task('Recurring', { dueDate: '2026-12-10' });
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);

    const closed = await core.updateTask(grant.ctx, { taskId: recurring.ref, expectedRevision: recurring.revision, changes: { statusId: fx.statusIds.closed } }, key(), SOON);

    expect(closed.response.spawnedRef).toMatch(/^TASK-[1-9][0-9]*$/);
    expect(closed.response.id).toBe(recurring.id);
  });

  it('[core:task-locator-in-writes] the same refusal, in the same order, with the ref and with the id', async () => {
    const target = await task('Target');
    const grant = await agent();
    const change = { priority: 'high' } as const;
    const update = (ctx: AgentCtx, locator: string, expectedRevision = target.revision, changes: Record<string, unknown> = change) =>
      core.updateTask(ctx, { taskId: locator, expectedRevision, changes }, key(), NOW);

    const missing = await bothWays(unknownTask, (locator) => update(grant.ctx, locator));
    expect(missing.byRef).toEqual(missing.byId);
    expect(missing.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const empty = await bothWays(unknownTask, (locator) => update(grant.ctx, locator, 1, {}));
    expect(empty.byRef).toEqual(empty.byId);
    expect(empty.byRef).toEqual({ error: { kind: 'validation', issues: [{ path: ['changes'], code: 'empty_changes' }] } });

    const stale = await bothWays(target, (locator) => update(grant.ctx, locator, target.revision + 5));
    expect(stale.byRef).toEqual(stale.byId);
    expect(stale.byRef).toEqual({ error: { kind: 'conflict', reason: 'revision' } });

    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Other' });
    const outside = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id, title: 'Outside the root' });
    const scoped = await agent({ root: { kind: 'list', id: fx.listId }, fresh: true });
    const rooted = await bothWays(outside, (locator) => update(scoped.ctx, locator, outside.revision));
    expect(rooted.byRef).toEqual(rooted.byId);
    expect(rooted.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });
    expect(await outcomeOf(update(scoped.ctx, target.ref))).toMatchObject({ ok: { replayed: false } });

    const old = await task('Archived one');
    await archiveTask(testDb.db, old.id);
    const archived = await bothWays(old, (locator) => update(grant.ctx, locator, old.revision));
    expect(archived.byRef).toEqual(archived.byId);
    expect(archived.byRef).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] } });
  });

  it('[core:task-locator-in-writes] a revoked connection is forbidden whatever the locator names; the person and a local_only space too (the ref as the id)', async () => {
    const target = await task('Target');
    const ended = await agent({ fresh: true });
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, ended.tokenId));
    const noSession = await bothWays(target, (locator) => core.updateTask(ended.ctx, { taskId: locator, expectedRevision: target.revision, changes: { priority: 'high' } }, key(), SOON));
    expect(noSession.byRef).toEqual(noSession.byId);
    expect(noSession.byRef).toEqual({ error: { kind: 'forbidden' } });

    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private', position: 'a1' });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, privateSpace.id));
    const privateList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id, name: 'Private list' });
    const hidden = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: privateList.list.id, title: 'Local only' });
    const grant = await agent();
    const local = await bothWays(hidden, (locator) => core.updateTask(grant.ctx, { taskId: locator, expectedRevision: hidden.revision, changes: { priority: 'high' } }, key(), NOW));
    expect(local.byRef).toEqual(local.byId);
    expect(local.byRef).toEqual({ error: { kind: 'forbidden' } });
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(0);
  });

  it('[core:task-locator-in-writes] the key is the request as it was sent: the same key with the same ref replays, with the id it is another request (conflict idempotency)', async () => {
    const grant = await agent();
    const target = await task('Repeated');
    const idempotencyKey = key();
    const input = { taskId: target.ref, expectedRevision: target.revision, changes: { priority: 'high' } } as const;

    const first = await core.updateTask(grant.ctx, input, idempotencyKey, NOW);
    const again = await core.updateTask(grant.ctx, input, idempotencyKey, SOON);
    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await usedOf(grant.sessionId, 'update_task')).toBe(1);
    expect(await outcomeOf(core.updateTask(grant.ctx, { ...input, taskId: target.id }, idempotencyKey, SOON))).toEqual({ error: { kind: 'conflict', reason: 'idempotency' } });
    expect(await usedOf(grant.sessionId, 'update_task')).toBe(1);
    expect((await activityOf(testDb.db, fx.workspaceId, target.id)).filter((entry) => entry.operation === 'update_task')).toHaveLength(1);
  });
});

describe('[core:task-locator-in-writes] create_task with the parent by id or by ref', () => {
  it('[core:task-locator-in-writes] a subtask by the parent ref has the parent id, at the end of the parent\'s subtasks, with the same activity as by id', async () => {
    const grant = await agent();
    const parent = await task('Parent');
    const byId = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Child 1', parentTaskId: parent.id }, key(), NOW);
    const byRef = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Child 2', parentTaskId: parent.ref }, key(), NOW);

    expect(byRef.replayed).toBe(false);
    const rows = await testDb.db.select({ id: tasks.itemId, parent: tasks.parentTaskId, position: tasks.position }).from(tasks).where(eq(tasks.parentTaskId, parent.id));
    expect(rows.map((row) => row.id).sort()).toEqual([byId.response.id, byRef.response.id].sort());
    const [first, second] = [rows.find((row) => row.id === byId.response.id), rows.find((row) => row.id === byRef.response.id)];
    expect((second?.position ?? '') > (first?.position ?? '')).toBe(true);
    const created = (await activityOf(testDb.db, fx.workspaceId, byRef.response.id)).at(-1);
    expect(created).toMatchObject({ operation: 'create_task', actorId: fx.agentActorId });
    expect(created?.after).toMatchObject({ parentTaskId: parent.id, listId: fx.listId });
    expect(await usedOf(grant.sessionId, 'create_task')).toBe(2);
  });

  it('[core:task-locator-in-writes] the parent is only looked for after the connection and the stable source: a revoked connection is forbidden before a parent that does not exist', async () => {
    const ended = await agent();
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, ended.tokenId));
    for (const parentTaskId of [MISSING_REF, randomUUID()]) {
      expect(await outcomeOf(core.createTask(ended.ctx, { listId: fx.listId, title: 'Revoked', parentTaskId }, key(), SOON))).toEqual({ error: { kind: 'forbidden' } });
    }

    const grant = await agent();
    const first = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Imported', source: { system: 'obsidian', account: 'Vault', externalId: 'a.md' } }, key(), NOW);
    for (const parentTaskId of [MISSING_REF, randomUUID()]) {
      const again = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Imported', parentTaskId, source: { system: 'obsidian', account: 'Vault', externalId: 'a.md' } }, key(), SOON);
      expect(again).toEqual({ response: first.response, replayed: true });
    }
    expect((await activityOf(testDb.db, fx.workspaceId, first.response.id)).filter((entry) => entry.operation === 'create_task')).toHaveLength(1);
  });

  it('[core:task-locator-in-writes] the parent rules are the same with the ref and with the id: not found, another list, a subtask, archived', async () => {
    const grant = await agent();
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskId: parent.id });
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });
    const elsewhere = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id, title: 'In another list' });
    const old = await task('Archived one');
    await archiveTask(testDb.db, old.id);
    const create = (parentTaskId: string) => core.createTask(grant.ctx, { listId: fx.listId, title: 'New', parentTaskId }, key(), NOW);

    const cases = [
      { target: unknownTask, error: { kind: 'not_found', resource: 'task' } },
      { target: elsewhere, error: { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] } },
      { target: child, error: { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] } },
      { target: old, error: { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] } },
    ];
    for (const { target, error } of cases) {
      const outcome = await bothWays(target, create);
      expect(outcome.byRef).toEqual(outcome.byId);
      expect(outcome.byRef).toEqual({ error });
    }
    expect(await usedOf(grant.sessionId, 'create_task')).toBe(0);
    const [created] = await testDb.db.select({ total: count() }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_task'), eq(activity.sessionId, grant.sessionId)));
    expect(created?.total).toBe(0);
  });

  it('[core:task-locator-in-writes] the core takes the parent by ref for the person too (the REST body parse keeps the id only, in the API)', async () => {
    const parent = await task('Parent');
    const byRef = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Child by ref', parentTaskId: parent.ref }, key());
    expect(byRef.replayed).toBe(false);
    expect((await core.getTask(fx.ctx, byRef.response.id)).parentTaskId).toBe(parent.id);
  });
});

describe('[core:task-locator-in-writes] propose_plan with the tasks by id or by ref', () => {
  const idsOf = (plan: PlanOutput) => plan.operations.map((operation) => operation.taskId).sort();

  it('[core:task-locator-in-writes] a list that mixes ids and refs writes the plan with the ids (and the labels), the same as a list of ids; the key replays by what was sent', async () => {
    const grant = await agent();
    const [one, two, three] = [await task('One'), await task('Two'), await task('Three')];
    const mixed = await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive', taskIds: [one.ref, two.id, three.ref] }, key(), NOW);
    const plain = await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive', taskIds: [one.id, two.id, three.id] }, key(), NOW);

    expect(mixed.replayed).toBe(false);
    expect(idsOf(mixed.response)).toEqual([one.id, two.id, three.id].sort());
    expect(mixed.response.operations).toEqual(plain.response.operations);
    expect(mixed.response.labels).toEqual(plain.response.labels);
    expect(mixed.response.hash).toBe(plain.response.hash);
    const [stored] = await testDb.db.select({ operations: mutationPlans.operations }).from(mutationPlans).where(eq(mutationPlans.id, mixed.response.id));
    expect(JSON.stringify(stored?.operations)).not.toContain('TASK-');

    const idempotencyKey = key();
    const input: ProposePlanInput = { kind: 'archive', title: 'Another', taskIds: [one.ref] };
    const first = await core.proposePlan(grant.ctx, input, idempotencyKey, NOW);
    expect(await core.proposePlan(grant.ctx, input, idempotencyKey, SOON)).toEqual({ response: first.response, replayed: true });
    expect(await outcomeOf(core.proposePlan(grant.ctx, { ...input, taskIds: [one.id] }, idempotencyKey, SOON))).toEqual({ error: { kind: 'conflict', reason: 'idempotency' } });
    expect(await usedOf(grant.sessionId, 'propose_plan')).toBe(3);
  });

  it('[core:task-locator-in-writes] move and bulk_update by ref (a destination list, the changes) write the same plan as by id', async () => {
    const grant = await agent();
    const [one, two] = [await task('One'), await task('Two')];
    const destination = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination' });
    const byRef = await core.proposePlan(grant.ctx, { kind: 'move', title: 'Move', taskIds: [one.ref, two.ref], toListId: destination.list.id }, key(), NOW);
    const byId = await core.proposePlan(grant.ctx, { kind: 'move', title: 'Move', taskIds: [one.id, two.id], toListId: destination.list.id }, key(), NOW);
    expect(byRef.response.operations).toEqual(byId.response.operations);
    const bulk = await core.proposePlan(grant.ctx, { kind: 'bulk_update', title: 'Priority', taskIds: [two.ref, one.ref], changes: { priority: 'urgent' } }, key(), NOW);
    expect(bulk.response.kind).toBe('bulk_update');
    expect(idsOf(bulk.response)).toEqual([one.id, two.id].sort());
  });

  it('[core:task-locator-in-writes] the same task by its ref and its id is duplicate_task at the item that repeats it; the same text twice too', async () => {
    const grant = await agent();
    const [one, two] = [await task('One'), await task('Two')];
    const propose = (taskIds: string[]) => outcomeOf(core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive', taskIds }, key(), NOW));

    expect(await propose([one.ref, two.id, one.id])).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskIds', 2], code: 'duplicate_task' }] } });
    expect(await propose([one.id, one.ref])).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskIds', 1], code: 'duplicate_task' }] } });
    expect(await propose([one.ref, one.ref])).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskIds', 1], code: 'duplicate_task' }] } });
    expect(await propose([one.id, one.id])).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskIds', 1], code: 'duplicate_task' }] } });
    expect(await usedOf(grant.sessionId, 'propose_plan')).toBe(0);
    const [plans] = await testDb.db.select({ total: count() }).from(mutationPlans).where(eq(mutationPlans.workspaceId, fx.workspaceId));
    expect(plans?.total).toBe(0);
  });

  it('[core:task-locator-in-writes] the same refusals, in the same order, by ref and by id: not found, outside the places, revoked connection, local_only, archived', async () => {
    const target = await task('Target');
    const grant = await agent();
    const propose = (ctx: AgentCtx, locator: string) => core.proposePlan(ctx, { kind: 'archive', title: 'Archive', taskIds: [locator] }, key(), NOW);

    const missing = await bothWays(unknownTask, (locator) => propose(grant.ctx, locator));
    expect(missing.byRef).toEqual(missing.byId);
    expect(missing.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });
    const oneMissing = await outcomeOf(core.proposePlan(grant.ctx, { kind: 'archive', title: 'A', taskIds: [target.ref, MISSING_REF] }, key(), NOW));
    expect(oneMissing).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Other' });
    const outside = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id, title: 'Outside the root' });
    const scoped = await agent({ root: { kind: 'list', id: fx.listId }, fresh: true });
    const rooted = await bothWays(outside, (locator) => propose(scoped.ctx, locator));
    expect(rooted.byRef).toEqual(rooted.byId);
    expect(rooted.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const ended = await agent({ fresh: true });
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, ended.tokenId));
    const noSession = await bothWays(target, (locator) => core.proposePlan(ended.ctx, { kind: 'archive', title: 'A', taskIds: [locator] }, key(), SOON));
    expect(noSession.byRef).toEqual(noSession.byId);
    expect(noSession.byRef).toEqual({ error: { kind: 'forbidden' } });

    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private', position: 'a1' });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, privateSpace.id));
    const privateList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id, name: 'Private list' });
    const hidden = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: privateList.list.id, title: 'Local only' });
    const local = await bothWays(hidden, (locator) => propose(grant.ctx, locator));
    expect(local.byRef).toEqual(local.byId);
    expect(local.byRef).toEqual({ error: { kind: 'forbidden' } });

    const old = await task('Archived one');
    await archiveTask(testDb.db, old.id);
    const archived = await bothWays(old, (locator) => propose(grant.ctx, locator));
    expect(archived.byRef).toEqual(archived.byId);
    expect(archived.byRef).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskIds', 0], code: 'task_archived' }] } });
    expect(await usedOf(grant.sessionId, 'propose_plan')).toBe(0);
  });
});

describe('[core:task-locator-in-writes] the agent comment by id or by ref', () => {
  const comment = (ctx: AgentCtx, locator: string, idempotencyKey = key(), now = NOW) => core.addAgentComment(ctx, locator, { bodyMd: "Agent's text" }, idempotencyKey, now);

  it('[core:task-locator-in-writes] the ref writes the comment on the task, with its activity, as the id does', async () => {
    const grant = await agent();
    const byId = await task('Commented by id');
    const byRef = await task('Commented by ref');

    const withId = await comment(grant.ctx, byId.id);
    const withRef = await comment(grant.ctx, byRef.ref);

    expect(withRef.replayed).toBe(false);
    expect(withRef.response).toMatchObject({ taskId: byRef.id, bodyMd: "Agent's text", author: { id: fx.agentActorId } });
    expect({ ...withRef.response, id: '', taskId: '', createdAt: '' }).toEqual({ ...withId.response, id: '', taskId: '', createdAt: '' });
    const entries = (await activityOf(testDb.db, fx.workspaceId, byRef.id)).filter((entry) => entry.operation === 'add_comment');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorId: fx.agentActorId, before: null, after: { commentId: withRef.response.id } });
    expect((await core.getTask(fx.ctx, byRef.id)).revision).toBe(byRef.revision);
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.add_comment).toBe(2);
  });

  it('[core:task-locator-in-writes] the same refusal, in the same order, by ref and by id: not found, outside the places, revoked connection, local_only, archived', async () => {
    const target = await task('Target of the comment');
    const grant = await agent();

    const missing = await bothWays(unknownTask, (locator) => comment(grant.ctx, locator));
    expect(missing.byRef).toEqual(missing.byId);
    expect(missing.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Other of the comment' });
    const outside = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: otherList.list.id, title: 'Outside the root' });
    const scoped = await agent({ root: { kind: 'list', id: fx.listId }, fresh: true });
    const rooted = await bothWays(outside, (locator) => comment(scoped.ctx, locator));
    expect(rooted.byRef).toEqual(rooted.byId);
    expect(rooted.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const ended = await agent({ fresh: true });
    await testDb.db.update(connections).set({ revokedAt: NOW }).where(eq(connections.id, ended.tokenId));
    const noSession = await bothWays(target, (locator) => comment(ended.ctx, locator, key(), SOON));
    expect(noSession.byRef).toEqual(noSession.byId);
    expect(noSession.byRef).toEqual({ error: { kind: 'forbidden' } });

    const privateSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private of the comment', position: 'a1' });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, privateSpace.id));
    const privateList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: privateSpace.id, name: 'Private List of the comment' });
    const hidden = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: privateList.list.id, title: 'Local only' });
    const local = await bothWays(hidden, (locator) => comment(grant.ctx, locator));
    expect(local.byRef).toEqual(local.byId);
    expect(local.byRef).toEqual({ error: { kind: 'not_found', resource: 'task' } });

    const old = await task('Archived one of the comment');
    await archiveTask(testDb.db, old.id);
    const archived = await bothWays(old, (locator) => comment(grant.ctx, locator));
    expect(archived.byRef).toEqual(archived.byId);
    expect(archived.byRef).toEqual({ error: { kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] } });
    expect(await usedOf(grant.sessionId, 'add_comment')).toBe(0);
  });

  it('[core:task-locator-in-writes] the key is the request as it was sent: the same ref replays, the id in its place is conflict idempotency', async () => {
    const grant = await agent();
    const target = await task('Commented twice');
    const idempotencyKey = key();

    const first = await comment(grant.ctx, target.ref, idempotencyKey);
    expect(await comment(grant.ctx, target.ref, idempotencyKey, SOON)).toEqual({ response: first.response, replayed: true });
    expect(await outcomeOf(comment(grant.ctx, target.id, idempotencyKey, SOON))).toEqual({ error: { kind: 'conflict', reason: 'idempotency' } });
    expect(await outcomeOf(comment(grant.ctx, 'TASK-01', key(), SOON))).toMatchObject({ error: { kind: 'validation' } });
    expect((await core.listComments(fx.ctx, target.id, {})).items).toHaveLength(1);
  });
});

describe('[core:task-locator-in-writes] what a refusal leaves behind', () => {
  it('[core:task-locator-in-writes] a refused write by ref leaves no key and no activity, like the id', async () => {
    const grant = await agent();
    const target = await task('Target');
    await outcomeOf(core.updateTask(grant.ctx, { taskId: MISSING_REF, expectedRevision: 1, changes: { priority: 'high' } }, key(), NOW));
    await outcomeOf(core.updateTask(grant.ctx, { taskId: target.ref, expectedRevision: target.revision + 9, changes: { priority: 'high' } }, key(), NOW));
    const [keys] = await testDb.db.select({ total: count() }).from(idempotencyKeys).where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, 'update_task')));
    expect(keys?.total).toBe(0);
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(0);
    expect((await activityOf(testDb.db, fx.workspaceId, target.id)).filter((entry) => entry.operation === 'update_task')).toEqual([]);
  });
});
