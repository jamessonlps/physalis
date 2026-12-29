import { ListId, WorkspaceId, type TaskOutput } from '@physalis/contracts';
import { items, tasks } from '@physalis/db';
import {
  createCoreFixture,
  endSession,
  grantAgentSession,
  holdLock,
  openTestDb,
  setTaskPosition,
  taskState,
  undoActivity,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { compareManualOrder, keyBetween } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockListPositions } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: Core;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return 'approved';
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    if (error instanceof PersistenceError) return { sqlstate: error.code };
    throw error;
  }
}

async function manualOrder(fx: CoreFixture): Promise<{ id: string; title: string; position: string }[]> {
  const rows = await testDb.db
    .select({ id: items.id, title: items.title, statusId: tasks.statusId, position: tasks.position })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.listId, fx.listId), isNull(tasks.parentTaskId)));
  return rows.sort(compareManualOrder);
}

async function scenario(round: number) {
  const fx = await createCoreFixture(testDb.db, `Workspace for undo with rebalancing ${String(round)}`);
  const create = async (ctx: { workspaceId: string; actorId: string }, title: string): Promise<TaskOutput> => {
    const { response } = await core.createTask(ctx, { listId: fx.listId, title }, randomUUID());
    return core.getTask(fx.ctx, response.id);
  };
  const [p1, p2, p3, p4] = [await create(fx.ctx, 'P1'), await create(fx.ctx, 'P2'), await create(fx.ctx, 'P3'), await create(fx.ctx, 'P4')];
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const i1 = await create(grant.ctx, 'I1');
  const i2 = await create(grant.ctx, 'I2');
  for (const task of [p2, p3]) {
    await core.updateTask(grant.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: `${task.title} from the agent` } }, randomUUID());
  }
  await endSession(core, fx.ctx, grant.sessionId);
  await setTaskPosition(testDb.db, p2.id, p1.position);
  return { fx, sessionId: grant.sessionId, p1, p2, p3, p4, i1, i2 };
}

describe('[core:undo-with-rebalancing] undo and reorder_task with rebalancing in the same list, in parallel', () => {
  it('[core:undo-with-rebalancing] 12 rounds, in both starting orders and with both writes held on the position lock: no deadlock, each task compensated once and the total order preserved', async () => {
    for (let round = 0; round < 12; round += 1) {
      const { fx, sessionId, p1, p2, p3, p4, i1, i2 } = await scenario(round);
      const before = (await manualOrder(fx)).map((row) => row.title);
      expect(before).toEqual(['P1', 'P2 from the agent', 'P3 from the agent', 'P4', 'I1', 'I2']);
      const writes = {
        undo: () => outcomeOf(core.undoAgentSession(fx.ctx, sessionId, `undo-${String(round)}`)),
        reorder: () =>
          outcomeOf(
            core.reorderTask(fx.ctx, { taskId: p4.id, expectedRevision: 1, beforeTaskId: p1.id, afterTaskId: p2.id }, `reorder-${String(round)}`),
          ),
      };
      const held =
        round % 2 === 1
          ? await holdLock(testDb.db, (tx) => lockListPositions(tx, WorkspaceId.parse(fx.workspaceId), ListId.parse(fx.listId)))
          : undefined;
      const undoFirst = Math.floor(round / 2) % 2 === 0;
      const undo = undoFirst ? writes.undo() : undefined;
      const reorder = writes.reorder();
      const undoLate = undo ?? writes.undo();
      if (held !== undefined) {
        await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === 2, {
          timeoutMs: 10_000,
          description: 'the undo and the reorder_task to wait for the positions lock of the list',
        });
        await held.release();
      }

      expect(await Promise.all([undoLate, reorder])).toEqual(['approved', 'approved']);

      const compensations = await undoActivity(testDb.db, fx.workspaceId);
      expect(compensations.map((entry) => entry.itemId).sort()).toEqual([i1.id, i2.id, p2.id, p3.id].sort());
      expect((await taskState(testDb.db, fx.workspaceId, i1.id)).archivedAt).not.toBeNull();
      expect((await taskState(testDb.db, fx.workspaceId, i2.id)).archivedAt).not.toBeNull();
      expect((await taskState(testDb.db, fx.workspaceId, p2.id)).title).toBe('P2');
      expect((await taskState(testDb.db, fx.workspaceId, p3.id)).title).toBe('P3');
      const after = await manualOrder(fx);
      expect(after.map((row) => row.title)).toEqual(['P1', 'P4', 'P2', 'P3', 'I1', 'I2']);
      expect(new Set(after.map((row) => row.position)).size).toBe(after.length);
      for (const row of after) expect(keyBetween(row.position, null)).not.toBeNull();
      expect((await taskState(testDb.db, fx.workspaceId, p4.id)).revision).toBe(2);
      expect((await taskState(testDb.db, fx.workspaceId, p1.id)).revision).toBe(1);
    }
  }, 120_000);
});
