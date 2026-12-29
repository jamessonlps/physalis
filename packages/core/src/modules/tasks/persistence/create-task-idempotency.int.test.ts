import { WorkspaceId } from '@physalis/contracts';
import { idempotencyKeys, items } from '@physalis/db';
import {
  createCoreFixture,
  grantAgentSession,
  openTestDb,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { getTask } from './read-task.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

async function holdStructureLock(workspaceId: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await lockWorkspaceStructure(tx, WorkspaceId.parse(workspaceId));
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

describe('[core:concurrent-key] same key in simultaneous calls', () => {
  it('[core:concurrent-key] 10 simultaneous calls: one task, one activity, one ref number and identical responses', async () => {
    const input = { listId: fx.listId, title: 'Request repeated by the agent' };

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => createTask(testDb.db, fx.ctx, input, 'same-key')),
    );

    const [first] = responses;
    expect(first?.ref).toBe('TASK-1');
    expect(first?.revision).toBe(1);
    for (const response of responses) expect(response).toEqual(first);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual({
      items: 1,
      tasks: 1,
      activity: 1,
      idempotencyKeys: 1,
      nextTaskNumber: 2,
    });
    const next = await createTask(testDb.db, fx.ctx, { ...input, title: 'Another request' }, 'other-key');
    expect(next.ref).toBe('TASK-2');
  });

  it('[core:concurrent-key] with the first transaction still open, the other 9 wait for the key in the database and then return its response', async () => {
    const input = { listId: fx.listId, title: 'Simultaneous request' };
    const lock = await holdStructureLock(fx.workspaceId);

    const calls = Array.from({ length: 10 }, () => createTask(testDb.db, fx.ctx, input, 'key-waiting'));
    const settled = Promise.allSettled(calls);
    await waitFor(
      async () => (await waitingSessions(testDb.pool, 'advisory')) === 1 && (await waitingSessions(testDb.pool, 'transactionid')) === 9,
      { timeoutMs: 10_000, description: '1 call on the structural lock and 9 on the reserved key' },
    );
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).tasks).toBe(0);
    await lock.release();

    const results = await settled;
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const values = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(values).toHaveLength(10);
    expect(values[0]?.ref).toBe('TASK-1');
    for (const value of values) expect(value).toEqual(values[0]);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual({
      items: 1,
      tasks: 1,
      activity: 1,
      idempotencyKeys: 1,
      nextTaskNumber: 2,
    });
  });
});

describe('[core:divergent-request] same key with another request', () => {
  it('[core:divergent-request] another title or another field with the same key is an idempotency conflict, with no effect', async () => {
    const first = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Original' }, 'key-1');
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    for (const input of [
      { listId: fx.listId, title: 'Another title' },
      { listId: fx.listId, title: 'Original', priority: 'normal' as const },
      { listId: fx.listId, title: 'Original', taskType: 'bug' as const },
      { listId: fx.listId, title: 'Original', descriptionMd: 'with description' },
    ]) {
      const error = await rejectionOf(createTask(testDb.db, fx.ctx, input, 'key-1'));
      expect(error).toBeInstanceOf(DomainFailure);
      expect(error).toMatchObject({ error: { kind: 'conflict', reason: 'idempotency' } });
    }

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    const [stored] = await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.workspaceId, fx.workspaceId));
    expect(stored?.response).toEqual(first);
  });

  it('[core:divergent-request] the same request written another way, in another trace or another session, is not divergent', async () => {
    const first = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Plan ahead', priority: 'normal', taskType: 'task' }, 'key-2');

    const again = await createTask(
      testDb.db,
      { ...fx.ctx, traceId: 'a'.repeat(32), sessionId: 'another-session' },
      { priority: 'normal', title: '  Plan ahead  ', listId: fx.listId, descriptionMd: null },
      'key-2',
    );

    expect(again).toEqual(first);
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).tasks).toBe(1);
  });

  it('[core:divergent-request] the key belongs to the actor: another actor with the same key makes another request', async () => {
    const byPerson = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Same text' }, 'key-3');
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const byAgent = await createTask(
      testDb.db,
      agent.ctx,
      { listId: fx.listId, title: 'Another text' },
      'key-3',
    );

    expect(byAgent.id).not.toBe(byPerson.id);
    expect(byAgent.ref).toBe('TASK-2');
  });
});

describe('[core:lost-response] repeat after the commit', () => {
  it('[core:lost-response] repeating returns the original result, even with the task revision changed afterwards', async () => {
    const input = { listId: fx.listId, title: 'Answer lost in the network' };
    const original = await createTask(testDb.db, fx.ctx, input, 'lost');
    await testDb.db.update(items).set({ revision: 2 }).where(eq(items.id, original.id));

    const repeated = await createTask(testDb.db, fx.ctx, input, 'lost');

    expect(repeated).toEqual(original);
    expect(repeated.revision).toBe(1);
    expect((await getTask(testDb.db, fx.ctx, original.id)).revision).toBe(2);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toMatchObject({ tasks: 1, activity: 1, nextTaskNumber: 2 });
  });

  it('a stored response outside the contract becomes a PersistenceError, without the parse message', async () => {
    const input = { listId: fx.listId, title: 'Answer corrupted' };
    await createTask(testDb.db, fx.ctx, input, 'corrupted');
    await testDb.db.update(idempotencyKeys).set({ response: { id: 'x' } }).where(eq(idempotencyKeys.key, 'corrupted'));

    const error = await rejectionOf(createTask(testDb.db, fx.ctx, input, 'corrupted'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: undefined, constraint: undefined, message: 'persistence failure' });
  });
});
