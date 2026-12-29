import type { TaskOutput } from '@physalis/contracts';
import {
  createCoreFixture,
  createTaskViaCore,
  endSession,
  grantAgentSession,
  holdLock,
  openTestDb,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { dispatchDueReminders } from '../../reminders/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the effects from Trash');
});

const key = () => `effects-${randomUUID()}`;

function create(title: string, extra: { parentTaskId?: string; dueDate?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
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

async function count(sqlText: string, params: unknown[]): Promise<number> {
  const result = await testDb.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${sqlText}`, params);
  return Number(result.rows[0]?.n ?? '0');
}

describe('[core:trash-no-reminder-or-recurrence] a deleted task fires no reminder and generates no recurrence', () => {
  it('[core:trash-no-reminder-or-recurrence] the reminder stops having a time, does not notify, and gets a time back when the task is restored', async () => {
    const task = await create('With reminder');
    const at = new Date(Date.now() + 3_600_000);
    const reminder = (await core.createReminder(fx.ctx, task.id, { kind: 'at', at: at.toISOString() }, key(), new Date())).response;
    const fireAt = async () => (await testDb.pool.query<{ fire_at: Date | null }>('SELECT fire_at FROM reminders WHERE id = $1', [reminder.id])).rows[0]?.fire_at ?? null;
    expect((await fireAt())?.getTime()).toBe(at.getTime());

    await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key());

    expect(await fireAt()).toBeNull();
    const later = new Date(at.getTime() + 3_600_000);
    expect(await dispatchDueReminders(testDb.db, fx.workspaceId, later, { lastAttempt: false })).toEqual({ sent: 0, recovered: 0, skipped: 0, failed: 0 });
    expect(await count('notifications WHERE workspace_id = $1', [fx.workspaceId])).toBe(0);

    await core.restoreFromTrash(fx.ctx, task.id, key());

    expect((await fireAt())?.getTime()).toBe(at.getTime());
    const delivered = await dispatchDueReminders(testDb.db, fx.workspaceId, later, { lastAttempt: false });
    expect(delivered.sent + delivered.recovered).toBe(1);
  });

  it('[core:trash-no-reminder-or-recurrence] closing the deleted recurring task (through the write or the batch) is refused and creates no occurrence; after restoring, closing generates just one', async () => {
    const task = await create('Recurring', { dueDate: '2026-11-20' });
    await core.setTaskRecurrence(fx.ctx, task.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key(), new Date());
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key());
    const tasksBefore = await count(`tasks WHERE workspace_id = $1`, [fx.workspaceId]);

    const direct = await outcomeOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { statusId: fx.statusIds.closed } }, key()));
    const bulk = await outcomeOf(core.bulkUpdateTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 2 }], changes: { statusId: fx.statusIds.closed } }, key(), new Date()));

    expect(direct).toEqual({ kind: 'not_found', resource: 'task' });
    expect(JSON.stringify(bulk)).not.toContain('"changed":1');
    expect(await count(`tasks WHERE workspace_id = $1`, [fx.workspaceId])).toBe(tasksBefore);

    await core.restoreFromTrash(fx.ctx, task.id, key());
    const closed = await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 3, changes: { statusId: fx.statusIds.closed } }, key());
    expect(closed.response.spawnedRef).toEqual(expect.any(String));
    expect(await count(`tasks WHERE workspace_id = $1`, [fx.workspaceId])).toBe(tasksBefore + 1);
  });
});

describe('[core:trash-session-undo] the session undo and the deleted task', () => {
  it('[core:trash-session-undo] the task that the session created and the person deleted later is preserved and listed, without an error and without touching it; the restored one goes back to being undone', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Created by the agent' }, key())).response;
    const kept = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Other from the agent' }, key())).response;
    await endSession(core, fx.ctx, grant.sessionId);
    await core.deleteTask(fx.ctx, created.id, { expectedRevision: 1 }, key());
    const state = async () => (await testDb.pool.query<{ id: string; revision: number; deleted_at: Date | null; archived_at: Date | null }>('SELECT id, revision, deleted_at, archived_at FROM items WHERE id = $1', [created.id])).rows[0];
    const before = await state();

    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    const result = await core.undoAgentSession(fx.ctx, grant.sessionId, key());

    expect(preview.items.map((item) => [item.title, item.effect, item.reason])).toEqual([
      ['Created by the agent', 'preserve', 'deleted_after_session'],
      ['Other from the agent', 'archive', 'created_by_session'],
    ]);
    expect(result.response.items.map((item) => [item.itemId, item.effect])).toEqual([
      [created.id, 'preserve'],
      [kept.id, 'archive'],
    ]);
    expect(await state()).toEqual(before);
    expect(await count(`activity WHERE workspace_id = $1 AND operation = 'undo_session' AND item_id = $2`, [fx.workspaceId, created.id])).toBe(0);
  });
});

describe('[core:trash-concurrency] deleting together with update_task and archiving', () => {
  it('[core:trash-concurrency] several rounds of delete, update_task and archive over the same family finish without deadlock, with a single deletion and the parent and the children together', async () => {
    const rounds = 12;
    for (let round = 0; round < rounds; round += 1) {
      const mother = await create(`Parent ${String(round)}`);
      const child = await create(`Child ${String(round)}`, { parentTaskId: mother.id });
      const outcomes = await Promise.all([
        outcomeOf(core.deleteTask(fx.ctx, mother.id, { expectedRevision: 1 }, key())),
        outcomeOf(core.updateTask(fx.ctx, { taskId: mother.id, expectedRevision: 1, changes: { title: `Changed ${String(round)}` } }, key())),
        outcomeOf(core.updateTask(fx.ctx, { taskId: child.id, expectedRevision: 1, changes: { title: `Child changed ${String(round)}` } }, key())),
        outcomeOf(core.archiveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: 1 }] }, key())),
        outcomeOf(core.deleteTask(fx.ctx, child.id, { expectedRevision: 1 }, key())),
      ]);

      for (const outcome of outcomes) expect(outcome).not.toHaveProperty('sqlstate');
      const rows = (await testDb.pool.query<{ id: string; deleted: boolean }>('SELECT id, deleted_at IS NOT NULL AS deleted FROM items WHERE id = ANY($1::uuid[])', [[mother.id, child.id]])).rows;
      const deleted = new Map(rows.map((row) => [row.id, row.deleted]));
      if (deleted.get(mother.id) === true) expect(deleted.get(child.id)).toBe(true);
    }
  });

  it('[core:trash-concurrency] deleting against the update_task that closes the recurring task (the lockForOccurrence path) finishes without deadlock and with a coherent outcome: either deleted without an occurrence, or closed with the occurrence and out of the trash', async () => {
    const rounds = 12;
    for (let round = 0; round < rounds; round += 1) {
      const task = await create(`Recurring ${String(round)}`, { dueDate: '2026-11-20' });
      await core.setTaskRecurrence(fx.ctx, task.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key(), new Date());
      const before = await count('tasks WHERE workspace_id = $1', [fx.workspaceId]);

      const [deleting, closing, archiving] = await Promise.all([
        outcomeOf(core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key())),
        outcomeOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, key())),
        outcomeOf(core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }] }, key())),
      ]);

      for (const outcome of [deleting, closing, archiving]) expect(outcome).not.toHaveProperty('sqlstate');
      const row = (await testDb.pool.query<{ deleted: boolean; revision: number }>('SELECT deleted_at IS NOT NULL AS deleted, revision FROM items WHERE id = $1', [task.id])).rows[0];
      const spawned = (await count('tasks WHERE workspace_id = $1', [fx.workspaceId])) - before;
      const succeeded = (outcome: unknown) => typeof outcome === 'object' && outcome !== null && 'response' in outcome;
      expect([deleting, closing, archiving].filter(succeeded)).toHaveLength(1);
      if (succeeded(deleting)) {
        expect(row).toEqual({ deleted: true, revision: 2 });
        expect(spawned).toBe(0);
      } else if (succeeded(closing)) {
        expect(row?.deleted).toBe(false);
        expect(spawned).toBe(1);
      } else {
        expect(row?.deleted).toBe(false);
        expect(spawned).toBe(0);
      }
    }
  });

  it('[core:trash-concurrency] the update_task that holds the row wins: the deletion waits, sees the new revision and conflicts without deleting; after deleted, the update_task sees the task as nonexistent', async () => {
    const task = await create('Contested');
    const writing = await holdLock(testDb.db, (tx) => tx.execute(sql`UPDATE items SET revision = revision + 1 WHERE id = ${task.id}`));
    const deleting = outcomeOf(core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 1, { timeoutMs: 10_000, description: 'the delete waits for the row' });
    await writing.release();

    expect(await deleting).toEqual({ kind: 'conflict', reason: 'revision' });
    expect(await count('items WHERE id = $1 AND deleted_at IS NULL', [task.id])).toBe(1);
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: 2 }, key());
    expect(await outcomeOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 3, changes: { title: 'Late' } }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
  });
});
