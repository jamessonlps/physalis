import { ListId, WorkspaceId, type TaskOutput } from '@physalis/contracts';
import { statuses } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createTaskViaCore,
  holdLock,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let destination: { id: string; notStarted: string; closed: string };

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Move concurrency workspace');
  const created = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination', position: 'a1' });
  destination = { id: created.list.id, notStarted: created.notStarted.id, closed: created.closed.id };
});

function create(title: string, extra: { listId?: string; parentTaskId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: extra.listId ?? fx.listId, title, ...extra });
}

function moveTo(task: TaskOutput, toListId: string = destination.id) {
  return core.moveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: task.revision }], toListId }, randomUUID());
}

function reorderToEnd(task: TaskOutput) {
  return core.reorderTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, beforeTaskId: null, afterTaskId: null, statusId: fx.statusIds.active }, randomUUID());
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

const isSuccess = (outcome: unknown) => typeof outcome === 'object' && outcome !== null && 'response' in outcome;
const REVISION = { kind: 'conflict', reason: 'revision' };

async function waitForWaits(event: 'advisory' | 'transactionid' | 'tuple', total: number, description: string): Promise<void> {
  await waitFor(async () => (await waitingSessions(testDb.pool, event)) === total, { timeoutMs: 10_000, description });
}

function holdPositions(listId: string) {
  return holdLock(testDb.db, (tx) => lockListPositions(tx, WorkspaceId.parse(fx.workspaceId), ListId.parse(listId)));
}

function holdStructure() {
  return holdLock(testDb.db, (tx) => lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId)));
}

function holdStatus(statusId: string) {
  return holdLock(testDb.db, (tx) => tx.select({ id: statuses.id }).from(statuses).where(eq(statuses.id, statusId)).for('update'));
}

describe('[core:move-concurrent-reorder] move in parallel with the other writes', () => {
  it('[core:move-concurrent-reorder] the move takes the position lock first: reorder_task waits and, without the task in the list it locked, gives conflict revision', async () => {
    const task = await create('Moved one');
    const held = await holdPositions(fx.listId);
    const moving = outcomeOf(moveTo(task));
    await waitForWaits('advisory', 1, 'the move waits for the source positions');
    const reorder = outcomeOf(reorderToEnd(task));
    await waitForWaits('advisory', 2, 'the reorder_task waits behind the move');
    await held.release();

    expect(isSuccess(await moving)).toBe(true);
    expect(await reorder).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, task.id)).toMatchObject({ listId: destination.id, statusId: destination.notStarted, revision: 2 });
  });

  it('[core:move-concurrent-reorder] reorder_task takes the position lock first: it writes, and the move sees the new revision and gives conflict revision', async () => {
    const task = await create('Reordered');
    const held = await holdPositions(fx.listId);
    const reorder = outcomeOf(reorderToEnd(task));
    await waitForWaits('advisory', 1, 'the reorder_task waits for the positions');
    const moving = outcomeOf(moveTo(task));
    await waitForWaits('advisory', 2, 'the move waits behind the reorder_task');
    await held.release();

    expect(isSuccess(await reorder)).toBe(true);
    expect(await moving).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, task.id)).toMatchObject({ listId: fx.listId, statusId: fx.statusIds.active, revision: 2 });
  });

  it('[core:move-concurrent-reorder] update_task and move on the same task, in both orders: whoever locks the row first writes, the other gives conflict revision, with no deadlock', async () => {
    const first = await create('Updated first');
    let held = await holdStatus(fx.statusIds.closed);
    const update = outcomeOf(core.updateTask(fx.ctx, { taskId: first.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, randomUUID()));
    await waitForWaits('transactionid', 1, 'the update_task stops with the task locked');
    const moving = outcomeOf(moveTo(first));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 2, {
      timeoutMs: 10_000,
      description: 'the move waits for the task row',
    });
    await held.release();
    expect(isSuccess(await update)).toBe(true);
    expect(await moving).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, first.id)).toMatchObject({ listId: fx.listId, revision: 2 });

    const second = await create('Moved one first');
    held = await holdStatus(destination.notStarted);
    const moving2 = outcomeOf(moveTo(second));
    await waitForWaits('transactionid', 1, 'the move stops with the task locked');
    const update2 = outcomeOf(core.updateTask(fx.ctx, { taskId: second.id, expectedRevision: 1, changes: { title: 'Edited' } }, randomUUID()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 2, {
      timeoutMs: 10_000,
      description: 'the update_task waits for the task row',
    });
    await held.release();
    expect(isSuccess(await moving2)).toBe(true);
    expect(await update2).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, second.id)).toMatchObject({ listId: destination.id, title: 'Moved one first', revision: 2 });
  });

  it('[core:move-concurrent-reorder] create_task of a subtask and move of its parent, in both orders: the child goes along, or is refused (parent_outside_list)', async () => {
    for (const order of ['create-first', 'move-first'] as const) {
      const mother = await create(`Parent ${order}`);
      const createChild = () => outcomeOf(core.createTask(fx.ctx, { listId: fx.listId, title: `Child ${order}`, parentTaskId: mother.id }, randomUUID()));
      const held = await holdStructure();
      const first = order === 'create-first' ? createChild() : outcomeOf(moveTo(mother));
      await waitForWaits('advisory', 1, 'the first write waits for the structural lock');
      const second = order === 'create-first' ? outcomeOf(moveTo(mother)) : createChild();
      await waitForWaits('advisory', 2, 'the second write to wait behind the first');
      await held.release();

      const [firstOutcome, secondOutcome] = await Promise.all([first, second]);

      if (order === 'create-first') {
        expect(isSuccess(firstOutcome)).toBe(true);
        expect(secondOutcome).toMatchObject({ response: { moved: [{ id: mother.id }, { parentTaskId: mother.id }] } });
      } else {
        expect(isSuccess(firstOutcome)).toBe(true);
        expect(secondOutcome).toEqual({ kind: 'validation', issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] });
      }
    }
  });

  it('[core:move-concurrent-reorder] two movers with crossed lists (A to B and B to A), in both forced orders and with no order (with a reorder_task on the source): all write, with no deadlock', async () => {
    for (const order of ['ab', 'ba'] as const) {
      const fromA = await create(`From A ${order}`);
      const fromB = await create(`From B ${order}`, { listId: destination.id });
      const held = await holdStructure();
      const first = outcomeOf(order === 'ab' ? moveTo(fromA) : moveTo(fromB, fx.listId));
      await waitForWaits('advisory', 1, 'the first move waits for the structural lock');
      const second = outcomeOf(order === 'ab' ? moveTo(fromB, fx.listId) : moveTo(fromA));
      await waitForWaits('advisory', 2, 'the second move waits behind the first');
      await held.release();

      expect((await Promise.all([first, second])).every(isSuccess)).toBe(true);
      expect((await taskState(testDb.db, fx.workspaceId, fromA.id)).listId).toBe(destination.id);
      expect((await taskState(testDb.db, fx.workspaceId, fromB.id)).listId).toBe(fx.listId);
    }
    for (let round = 0; round < 8; round += 1) {
      const fromA = await create(`Round A ${String(round)}`);
      const fromB = await create(`Round B ${String(round)}`, { listId: destination.id });
      const stays = await create(`Stays ${String(round)}`);
      const outcomes = await Promise.all([outcomeOf(moveTo(fromA)), outcomeOf(moveTo(fromB, fx.listId)), outcomeOf(reorderToEnd(stays))]);
      expect(outcomes.every(isSuccess)).toBe(true);
    }
  });
});
