import { WorkspaceId } from '@physalis/contracts';
import { items } from '@physalis/db';
import {
  createCoreFixture,
  createTaskViaCore,
  openTestDb,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { getTask } from './read-task.ts';
import { allocateRefNumber, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';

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

function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

describe('[core:serialized-subtask] subtasks in parallel', () => {
  it('[core:serialized-subtask] 12 subtasks in parallel under the same parent: all written, distinct positions after the existing one, with no deadlock', async () => {
    const parent = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Parent' });
    const existing = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Child existing', parentTaskId: parent.id });

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) =>
        createTask(testDb.db, fx.ctx, { listId: fx.listId, title: `Child ${String(index)}`, parentTaskId: parent.id }, randomUUID()),
      ),
    );

    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const children = await testDb.pool.query<{ position: string }>(
      'SELECT position FROM tasks WHERE workspace_id = $1 AND parent_task_id = $2',
      [fx.workspaceId, parent.id],
    );
    const positions = children.rows.map((row) => row.position);
    expect(positions).toHaveLength(13);
    expect(new Set(positions).size).toBe(13);
    expect(positions.filter((position) => byBytes(position, existing.position) <= 0)).toEqual([existing.position]);
  });

  it('[core:serialized-subtask] with another structural operation running in the workspace, the creation waits for the lock and sees its result', async () => {
    const parent = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Parent that will be archived' });
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markLocked = () => {};
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    const archive = testDb.db.transaction(async (tx) => {
      await lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId));
      markLocked();
      await released;
      await tx.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, parent.id));
    });
    await locked;

    const creation = createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Child', parentTaskId: parent.id }, 'during');
    const outcome = creation.then(
      () => 'created',
      (error: unknown) => error,
    );
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 1, {
      timeoutMs: 10_000,
      description: 'the creation of the subtask waits for the structural lock',
    });
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).tasks).toBe(1);
    release();
    await archive;

    const error = await outcome;
    expect(error).toBeInstanceOf(DomainFailure);
    expect(error).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_archived' }] } });
    expect((await getTask(testDb.db, fx.ctx, parent.id)).archivedAt).not.toBeNull();
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).tasks).toBe(1);
  });
});

describe('[core:concurrent-refs] parallel creations', () => {
  it('[core:concurrent-refs] 50 parallel creations with different keys: unique refs from TASK-1 to TASK-50 and distinct positions', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, index) =>
        createTask(testDb.db, fx.ctx, { listId: fx.listId, title: `Task ${String(index)}` }, `parallel-${String(index)}`),
      ),
    );

    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const refs = await testDb.pool.query<{ ref: string; position: string }>(
      `SELECT i.ref, t.position FROM items i JOIN tasks t ON t.workspace_id = i.workspace_id AND t.item_id = i.id
       WHERE i.workspace_id = $1`,
      [fx.workspaceId],
    );
    const numbers = refs.rows.map((row) => Number(row.ref.replace('TASK-', ''))).sort((x, y) => x - y);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(new Set(refs.rows.map((row) => row.position)).size).toBe(50);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual({
      items: 50,
      tasks: 50,
      activity: 50,
      idempotencyKeys: 50,
      nextTaskNumber: 51,
    });
  });

  it('[core:concurrent-refs] the counter alone, without the structural lock, never gives the same number to two transactions', async () => {
    const workspaceId = WorkspaceId.parse(fx.workspaceId);

    const numbers = await Promise.all(
      Array.from({ length: 20 }, () => testDb.db.transaction(async (tx) => allocateRefNumber(tx, workspaceId, 'TASK'))),
    );

    expect([...numbers].sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).nextTaskNumber).toBe(21);
  });

  it('[core:concurrent-refs] parallel creations in two workspaces do not mix: each one numbers from 1', async () => {
    const other = await createCoreFixture(testDb.db);

    await Promise.all(
      Array.from({ length: 20 }, (_, index) => {
        const target = index % 2 === 0 ? fx : other;
        return createTask(testDb.db, target.ctx, { listId: target.listId, title: `T${String(index)}` }, `k-${String(index)}`);
      }),
    );

    for (const target of [fx, other]) {
      const rows = await testDb.pool.query<{ ref: string }>('SELECT ref FROM items WHERE workspace_id = $1', [target.workspaceId]);
      expect(rows.rows.map((row) => row.ref).sort()).toEqual(
        Array.from({ length: 10 }, (_, index) => `TASK-${String(index + 1)}`).sort(),
      );
    }
  });
});
