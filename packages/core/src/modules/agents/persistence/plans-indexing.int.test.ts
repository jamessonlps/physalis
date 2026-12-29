import type { PlanOutput, ProposePlanInput, Recurrence } from '@physalis/contracts';
import { lists } from '@physalis/db';
import { createCoreFixture, createList, grantAgentSession, openTestDb, taskState, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue } from '../../../queue/index.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';

let testDb: TestDb;
let boss: PgBoss;
let core: ApiCore;
let fx: CoreFixture;
let grant: AgentGrant;

const NOW = new Date('2026-11-19T15:00:00.000Z');
const SOON = new Date('2026-11-19T15:05:00.000Z');
const LATE = new Date('2026-11-19T15:16:00.000Z');
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the indexed plans');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
  await clearJobs();
});

const key = () => `k-${randomUUID()}`;

async function clearJobs() {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
}

async function queued(): Promise<Record<string, number>> {
  const result = await testDb.pool.query<{ key: string; total: number }>(
    `SELECT singleton_key AS key, count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' GROUP BY singleton_key`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.key, row.total]));
}

async function task(title: string, extra: Record<string, unknown> = {}) {
  return (await core.createTask(fx.ctx, { listId: fx.listId, title, ...extra }, key())).response;
}

async function propose(input: ProposePlanInput): Promise<PlanOutput> {
  return (await core.proposePlan(grant.ctx, input, key(), NOW)).response;
}

const approve = async (plan: PlanOutput, now: Date = SOON) => (await core.approvePlan(fx.ctx, plan.id, key(), now)).response.plan;

describe('[core:plan-approved-indexes] approving the plan enqueues the indexing', () => {
  it('[core:plan-approved-indexes] the batch enqueues one job per changed task and one for the created occurrence', async () => {
    const plain = await task('Simple');
    const other = await task('Other');
    const recurring = await task('Recurring', { dueDate: '2026-12-01' });
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
    const plan = await propose({ kind: 'bulk_update', title: 'Close', taskIds: [plain.id, other.id, recurring.id], changes: { statusId: fx.statusIds.closed } });
    await clearJobs();

    const decided = await approve(plan);

    expect(decided.state).toBe('applied');
    const outcome = decided.outcome;
    if (outcome?.kind !== 'applied') throw new Error('should apply');
    expect(outcome.spawnedRefs).toHaveLength(1);
    const spawned = await core.getTask(fx.ctx, outcome.spawnedRefs[0] ?? '');
    expect(await queued()).toEqual({ [plain.id]: 1, [other.id]: 1, [recurring.id]: 1, [spawned.id]: 1 });
  });

  it('[core:plan-approved-indexes] the move enqueues the moved tasks, with the subtasks that go along; one not in the plan does not enter', async () => {
    const parent = await task('Parent');
    const child = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Child', parentTaskId: parent.id }, key())).response;
    const alone = await task('Lonely');
    const stays = await task('Stays');
    const target = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Indexed Destination' });
    const plan = await propose({ kind: 'move', title: 'Move', taskIds: [parent.id, alone.id], toListId: target.list.id });
    await clearJobs();

    expect((await approve(plan)).state).toBe('applied');

    expect(await queued()).toEqual({ [parent.id]: 1, [child.id]: 1, [alone.id]: 1 });
    expect(await taskState(testDb.db, fx.workspaceId, stays.id)).toMatchObject({ listId: fx.listId });
  });

  it('[core:plan-approved-indexes] archiving enqueues nothing, like direct archiving: the task stays archived and reading hides it', async () => {
    const one = await task('To archive');
    const two = await task('To archive too');
    const plan = await propose({ kind: 'archive', title: 'Archive', taskIds: [one.id, two.id] });
    await clearJobs();

    expect((await approve(plan)).state).toBe('applied');

    expect(await queued()).toEqual({});
    for (const item of [one, two]) expect((await taskState(testDb.db, fx.workspaceId, item.id)).archivedAt).not.toBeNull();
  });

  it('[core:plan-approved-indexes] conflict, failure, expiry and refusal leave no job at all', async () => {
    const conflicted = await task('Changes later');
    const failing = await task('Will fail');
    const expiring = await task('Will expire');
    const rejected = await task('Will be rejected');
    const target = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination that disappears' });
    const conflictPlan = await propose({ kind: 'bulk_update', title: 'Priority', taskIds: [conflicted.id], changes: { priority: 'urgent' } });
    const failPlan = await propose({ kind: 'move', title: 'Move to the one that disappears', taskIds: [failing.id], toListId: target.list.id });
    const expirePlan = await propose({ kind: 'bulk_update', title: 'Will expire', taskIds: [expiring.id], changes: { priority: 'high' } });
    const rejectPlan = await propose({ kind: 'bulk_update', title: 'Reject', taskIds: [rejected.id], changes: { priority: 'high' } });
    await core.updateTask(fx.ctx, { taskId: conflicted.id, expectedRevision: conflicted.revision, changes: { title: 'Changed' } }, key(), NOW);
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, target.list.id));
    await clearJobs();

    expect(await approve(conflictPlan)).toMatchObject({ state: 'conflict' });
    expect(await approve(failPlan)).toMatchObject({ state: 'failed', outcome: { kind: 'failed', code: 'list_not_found' } });
    expect(await approve(expirePlan, LATE)).toMatchObject({ state: 'expired' });
    expect((await core.rejectPlan(fx.ctx, rejectPlan.id, key(), SOON)).response.plan.state).toBe('rejected');

    expect(await queued()).toEqual({});
    for (const item of [failing, expiring, rejected]) expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ revision: 1 });
  });
});
