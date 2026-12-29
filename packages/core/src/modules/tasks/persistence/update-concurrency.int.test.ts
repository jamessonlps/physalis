import type { UpdateTaskInput } from '@physalis/contracts';
import { items } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  grantAgentSession,
  type AgentGrant,
  idempotencyEntries,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { updateTask, updateTaskOutcome } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;
let agentCtx: AgentGrant['ctx'];

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
  agentCtx = (await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId })).ctx;
});

function changeOf(taskId: string, changes: UpdateTaskInput['changes'], expectedRevision = 1): UpdateTaskInput {
  return { taskId, expectedRevision, changes };
}

function domainErrorOf(result: PromiseSettledResult<unknown>): unknown {
  if (result.status === 'fulfilled') return 'approved';
  return result.reason instanceof DomainFailure ? result.reason.error : result.reason;
}

async function holdTaskRow(taskId: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await tx.select({ id: items.id }).from(items).where(eq(items.id, taskId)).for('update');
    markLocked();
    await released;
  });
  await locked;
  return {
    release: async () => {
      release();
      await holder;
    },
  };
}

async function expectOneWinner(taskId: string, round: string, results: PromiseSettledResult<unknown>[]) {
  const outcomes = results.map(domainErrorOf);
  expect(outcomes).toHaveLength(2);
  expect(outcomes).toContain('approved');
  expect(outcomes).toContainEqual({ kind: 'conflict', reason: 'revision' });
  const userWon = outcomes[0] === 'approved';
  const state = await taskState(testDb.db, fx.workspaceId, taskId);
  expect(state).toMatchObject(
    userWon
      ? { title: `By the person ${round}`, priority: 'high', dueDate: null, revision: 2 }
      : { title: `By the agent ${round}`, priority: null, dueDate: '2026-12-01', revision: 2 },
  );
  const entries = await activityOf(testDb.db, fx.workspaceId, taskId);
  expect(entries.map((entry) => [entry.operation, entry.actorId, entry.revision])).toEqual([
    ['create_task', fx.actorId, 1],
    ['update_task', userWon ? fx.actorId : fx.agentActorId, 2],
  ]);
  const keys = (await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key.endsWith(`-${round}`));
  expect(keys.map((entry) => entry.key)).toEqual([userWon ? `person-${round}` : `agent-${round}`]);
}

function racingUpdates(taskId: string, round: string) {
  const agent = agentCtx;
  return [
    updateTask(testDb.db, fx.ctx, changeOf(taskId, { title: `By the person ${round}`, priority: 'high' }), `person-${round}`),
    updateTask(testDb.db, agent, changeOf(taskId, { title: `By the agent ${round}`, dueDate: '2026-12-01' }), `agent-${round}`),
  ];
}

describe('[core:update-concurrent-same-revision] person and agent at the same revision', () => {
  it('[core:update-concurrent-same-revision] 12 rounds in parallel: one write goes through, the other gets conflict revision, and no edit gets mixed', async () => {
    for (let round = 0; round < 12; round += 1) {
      const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Task contested' });

      const results = await Promise.allSettled(racingUpdates(created.id, String(round)));

      await expectOneWinner(created.id, String(round), results);
    }
  });

  it('[core:update-concurrent-same-revision] with both writes already waiting for the task lock, the one that enters later reads the new revision and gets a conflict', async () => {
    const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Task contested' });
    const holder = await holdTaskRow(created.id);

    const racing = Promise.allSettled(racingUpdates(created.id, 'locked'));
    await waitFor(
      async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 2,
      { timeoutMs: 10_000, description: 'the two writes wait for the task lock' },
    );
    expect((await taskState(testDb.db, fx.workspaceId, created.id)).revision).toBe(1);
    await holder.release();

    await expectOneWinner(created.id, 'locked', await racing);
  });
});

describe('[core:update-concurrent-key] same key in simultaneous calls', () => {
  it('[core:update-concurrent-key] 10 simultaneous calls with the same request: one effect, one activity, revision + 1 and identical responses', async () => {
    const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Repeated request' });
    const input = changeOf(created.id, { title: 'Request repeated by the agent', priority: 'urgent' });

    const outcomes = await Promise.all(Array.from({ length: 10 }, () => updateTaskOutcome(testDb.db, fx.ctx, input, 'same-key')));

    const expected = { id: created.id, ref: created.ref, revision: 2, spawnedRef: null };
    for (const outcome of outcomes) expect(outcome.response).toEqual(expected);
    expect(outcomes.filter((outcome) => !outcome.replayed)).toHaveLength(1);
    expect(await taskState(testDb.db, fx.workspaceId, created.id)).toMatchObject({
      title: 'Request repeated by the agent',
      priority: 'urgent',
      revision: 2,
    });
    expect((await activityOf(testDb.db, fx.workspaceId, created.id)).map((entry) => entry.operation)).toEqual([
      'create_task',
      'update_task',
    ]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'same-key')).toEqual([
      { actorId: fx.actorId, operation: 'update_task', key: 'same-key', response: expected },
    ]);
  });

  it('[core:update-concurrent-key] with the key reserved by a write that fails on revision, the one waiting for the key reserves it as a new request and writes', async () => {
    const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Reused key' });
    const holder = await holdTaskRow(created.id);

    const stale = updateTask(testDb.db, fx.ctx, changeOf(created.id, { priority: 'high' }, 7), 'contested');
    const outcomeOfStale = stale.then(
      () => 'approved',
      (error: unknown) => (error instanceof DomainFailure ? error.error : error),
    );
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, {
      timeoutMs: 10_000,
      description: 'the first write waits for the task lock',
    });
    const fresh = updateTaskOutcome(testDb.db, fx.ctx, changeOf(created.id, { priority: 'high' }, 1), 'contested');
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 2, {
      timeoutMs: 10_000,
      description: 'the second write waits for the key reserved by the first',
    });
    await holder.release();

    expect(await outcomeOfStale).toEqual({ kind: 'conflict', reason: 'revision' });
    const expected = { id: created.id, ref: created.ref, revision: 2, spawnedRef: null };
    expect(await fresh).toEqual({ response: expected, replayed: false });
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'contested')).toEqual([
      { actorId: fx.actorId, operation: 'update_task', key: 'contested', response: expected },
    ]);
    expect(await taskState(testDb.db, fx.workspaceId, created.id)).toMatchObject({ priority: 'high', revision: 2 });
  });

  it('[core:update-divergent-request] in parallel, the same key with different requests: one goes through and the others get conflict idempotency', async () => {
    const created = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Priority contested' });
    const priorities = ['urgent', 'high', 'normal'] as const;

    const results = await Promise.allSettled(
      priorities.map((priority) => updateTask(testDb.db, fx.ctx, changeOf(created.id, { priority }), 'same-key')),
    );

    const outcomes = results.map(domainErrorOf);
    expect(outcomes.filter((outcome) => outcome === 'approved')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome !== 'approved')).toEqual([
      { kind: 'conflict', reason: 'idempotency' },
      { kind: 'conflict', reason: 'idempotency' },
    ]);
    const winner = priorities[outcomes.indexOf('approved')];
    expect(await taskState(testDb.db, fx.workspaceId, created.id)).toMatchObject({ priority: winner, revision: 2 });
  });
});
