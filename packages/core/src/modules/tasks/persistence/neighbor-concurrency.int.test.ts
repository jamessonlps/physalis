import type { TaskOutput } from '@physalis/contracts';
import { items, statuses, tasks } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  holdLock,
  idempotencyEntries,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { reorderTask } from './reorder-task.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { updateTask } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Neighbor workspace');
});

async function create(title: string, statusId: string): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, statusId });
}

function closeNeighbor(neighbor: TaskOutput, key: string) {
  return updateTask(testDb.db, fx.ctx, { taskId: neighbor.id, expectedRevision: neighbor.revision, changes: { statusId: fx.statusIds.closed } }, key);
}

function moveAfter(task: TaskOutput, neighbor: TaskOutput, key: string) {
  return reorderTask(
    testDb.db,
    fx.ctx,
    { taskId: task.id, expectedRevision: task.revision, statusId: fx.statusIds.active, beforeTaskId: neighbor.id, afterTaskId: null },
    key,
  );
}

function moveBetween(task: TaskOutput, neighbor: TaskOutput, other: TaskOutput, key: string) {
  return reorderTask(
    testDb.db,
    fx.ctx,
    { taskId: task.id, expectedRevision: task.revision, statusId: fx.statusIds.active, beforeTaskId: neighbor.id, afterTaskId: other.id },
    key,
  );
}

function holdStatus(statusId: string) {
  return holdLock(testDb.db, (tx) => tx.select({ id: statuses.id }).from(statuses).where(eq(statuses.id, statusId)).for('update'));
}

async function waitForRowWaits(total: number, description: string): Promise<void> {
  await waitFor(
    async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === total,
    { timeoutMs: 10_000, description },
  );
}

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    if (error instanceof PersistenceError) return { sqlstate: error.code };
    throw error;
  }
}

async function column(statusId: string): Promise<string[]> {
  const rows = await testDb.db
    .select({ title: items.title })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.listId, fx.listId), eq(tasks.statusId, statusId), isNull(items.archivedAt)))
    .orderBy(asc(tasks.position), asc(items.id));
  return rows.map((row) => row.title);
}

describe('[core:neighbor-changes-status] update_task that takes the neighbor out of the column in parallel with reorder_task', () => {
  it('[core:neighbor-changes-status] the update locks the neighbor first: the reorder waits for the lock, sees the neighbor outside the column and gives conflict order, writing nothing', async () => {
    const neighbor = await create('Neighbor', fx.statusIds.active);
    await create('Other', fx.statusIds.active);
    const moving = await create('Moved one', fx.statusIds.notStarted);
    const movingBefore = await taskState(testDb.db, fx.workspaceId, moving.id);
    const held = await holdStatus(fx.statusIds.closed);
    const update = outcomeOf(closeNeighbor(neighbor, 'close-neighbor'));
    await waitForRowWaits(1, 'the update_task stops with the neighbor locked');

    const reorder = outcomeOf(moveAfter(moving, neighbor, 'move-after-neighbor'));
    await waitForRowWaits(2, "the reorder_task waits for the neighbor's lock");
    await held.release();

    expect(await update).toEqual({ id: neighbor.id, ref: neighbor.ref, revision: 2, spawnedRef: null });
    expect(await reorder).toEqual({ kind: 'conflict', reason: 'order' });
    expect(await taskState(testDb.db, fx.workspaceId, moving.id)).toEqual(movingBefore);
    expect((await activityOf(testDb.db, fx.workspaceId, moving.id)).map((entry) => entry.operation)).toEqual(['create_task']);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).map((entry) => entry.key)).not.toContain('move-after-neighbor');
    expect(await column(fx.statusIds.active)).toEqual(['Other']);
    expect(await column(fx.statusIds.closed)).toEqual(['Neighbor']);
  });

  it('[core:neighbor-changes-status] the reorder locks the neighbor first: the update waits for the end of the reorder and goes in afterwards, without a deadlock', async () => {
    const neighbor = await create('Neighbor', fx.statusIds.active);
    const other = await create('Other', fx.statusIds.active);
    const moving = await create('Moved one', fx.statusIds.notStarted);
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: items.id }).from(items).where(eq(items.id, other.id)).for('no key update'));
    const reorder = outcomeOf(moveBetween(moving, neighbor, other, 'move-after-neighbor'));
    await waitForRowWaits(1, 'the reorder_task stops with the neighbor locked');

    const update = outcomeOf(closeNeighbor(neighbor, 'close-neighbor'));
    await waitForRowWaits(2, "the update_task waits for the neighbor's lock");
    expect((await taskState(testDb.db, fx.workspaceId, neighbor.id)).statusId).toBe(fx.statusIds.active);
    await held.release();

    expect(await reorder).toEqual({ id: moving.id, ref: moving.ref, statusId: fx.statusIds.active, revision: 2, spawnedRef: null });
    expect(await update).toEqual({ id: neighbor.id, ref: neighbor.ref, revision: 2, spawnedRef: null });
    const [movedAfter, neighborAfter, otherAfter] = await Promise.all(
      [moving, neighbor, other].map((task) => taskState(testDb.db, fx.workspaceId, task.id)),
    );
    if (movedAfter === undefined || neighborAfter === undefined || otherAfter === undefined) throw new Error('states missing');
    expect(comparePositions(neighborAfter.position, movedAfter.position)).toBe(-1);
    expect(comparePositions(movedAfter.position, otherAfter.position)).toBe(-1);
    expect(await column(fx.statusIds.active)).toEqual(['Moved one', 'Other']);
    expect(await column(fx.statusIds.closed)).toEqual(['Neighbor']);
    expect((await activityOf(testDb.db, fx.workspaceId, neighbor.id)).map((entry) => entry.operation)).toEqual(['create_task', 'update_task']);
  });

  it('[core:neighbor-changes-status] 10 rounds with no forced order: either the reorder goes in after the neighbor still in the column, or it gives conflict order; never a deadlock', async () => {
    for (let round = 0; round < 10; round += 1) {
      const neighbor = await create(`Neighbor ${String(round)}`, fx.statusIds.active);
      const moving = await create(`Moved one ${String(round)}`, fx.statusIds.notStarted);
      const writes = [
        () => outcomeOf(closeNeighbor(neighbor, `close-${String(round)}`)),
        () => outcomeOf(moveAfter(moving, neighbor, `move-${String(round)}`)),
      ];
      const started = round % 2 === 0 ? writes.map((write) => write()) : [...writes].reverse().map((write) => write()).reverse();

      const [update, reorder] = await Promise.all(started);

      expect(update).toEqual({ id: neighbor.id, ref: neighbor.ref, revision: 2, spawnedRef: null });
      const moved = await taskState(testDb.db, fx.workspaceId, moving.id);
      if (moved.revision === 2) {
        expect(reorder).toEqual({ id: moving.id, ref: moving.ref, statusId: fx.statusIds.active, revision: 2, spawnedRef: null });
        expect(moved.statusId).toBe(fx.statusIds.active);
        expect(comparePositions(neighbor.position, moved.position)).toBe(-1);
      } else {
        expect(reorder).toEqual({ kind: 'conflict', reason: 'order' });
        expect(moved.statusId).toBe(fx.statusIds.notStarted);
        expect(moved.revision).toBe(1);
      }
    }
  });
});
