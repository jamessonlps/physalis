import { UserId, type TaskChanges } from '@physalis/contracts';
import { activity, actors, notifications, reminders, users, workspaceMembers } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  taskState,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { dispatchDueReminders } from './reminder-dispatch.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const NOW = new Date('2026-11-15T12:00:00.000Z');
const MINUTE = 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the reminders');
});

const key = () => randomUUID();

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

async function task(overrides: { dueDate?: string | null; statusId?: string; title?: string } = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task with reminder', ...overrides });
}

const beforeDue = (daysBefore: number, time: string) => ({ kind: 'before_due', daysBefore, time }) as const;
const atTrigger = (instant: Date | string) => ({ kind: 'at', at: typeof instant === 'string' ? instant : instant.toISOString() }) as const;

async function remind(taskId: string, trigger: ReturnType<typeof beforeDue> | ReturnType<typeof atTrigger>, ctx = fx.ctx, now = NOW) {
  return (await core.createReminder(ctx, taskId, trigger, key(), now)).response;
}

async function row(id: string) {
  const [found] = await testDb.db
    .select({
      fireAt: reminders.fireAt,
      firedFor: reminders.firedFor,
      state: reminders.state,
      sentAt: reminders.sentAt,
      errorCode: reminders.errorCode,
      attempts: reminders.attempts,
      deletedAt: reminders.deletedAt,
    })
    .from(reminders)
    .where(eq(reminders.id, id));
  if (found === undefined) throw new Error('reminder missing');
  return found;
}

const fireAtOf = async (id: string) => (await row(id)).fireAt?.toISOString() ?? null;

async function update(taskId: string, changes: TaskChanges) {
  const current = await core.getTask(fx.ctx, taskId);
  return core.updateTask(fx.ctx, { taskId, expectedRevision: current.revision, changes }, key(), NOW);
}

async function userIdOf(actorId: string): Promise<string> {
  const [found] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, actorId));
  if (found?.userId == null) throw new Error('actor without a user');
  return found.userId;
}

async function setTimeZone(actorId: string, timezone: string): Promise<void> {
  await testDb.db.update(users).set({ timezone }).where(eq(users.id, await userIdOf(actorId)));
}

const reminderActivity = (taskId: string) =>
  testDb.db
    .select({ operation: activity.operation, revision: activity.revision, before: activity.before, after: activity.after, actorId: activity.actorId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId), eq(activity.operation, 'add_reminder')))
    .orderBy(asc(activity.createdAt), asc(activity.id));

async function fingerprint(): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const table of ['reminders', 'notifications', 'activity', 'idempotency_keys', 'items']) {
    const { rows } = await testDb.pool.query<{ digest: string | null }>(`SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) AS digest FROM ${table} t`);
    result[table] = rows[0]?.digest ?? 'empty';
  }
  return result;
}

describe('[core:reminder-schedule] scheduling a reminder', () => {
  it('[core:reminder-schedule] "at" and "before_due" store the fire_at in the author\'s time zone, scheduled and without error', async () => {
    const target = await task({ dueDate: '2026-11-20' });

    const byInstant = await remind(target.id, atTrigger('2026-11-18T10:00:00-03:00'));
    const byDue = await remind(target.id, beforeDue(1, '09:00'));
    await setTimeZone(fx.actorId, 'America/New_York');
    const inNewYork = await remind(target.ref, beforeDue(0, '09:00'));

    expect(byInstant).toEqual({
      id: byInstant.id,
      taskId: target.id,
      trigger: { kind: 'at', at: '2026-11-18T13:00:00.000Z' },
      fireAt: '2026-11-18T13:00:00.000Z',
      state: 'scheduled',
      sentAt: null,
      errorCode: null,
    });
    expect(byDue).toMatchObject({ trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' }, fireAt: '2026-11-19T12:00:00.000Z' });
    expect(inNewYork).toMatchObject({ taskId: target.id, fireAt: '2026-11-20T14:00:00.000Z' });
    expect(await fireAtOf(byDue.id)).toBe('2026-11-19T12:00:00.000Z');
    expect((await core.listReminders(fx.ctx, target.ref)).items.map((item) => item.id)).toEqual([byInstant.id, byDue.id, inNewYork.id]);
  });

  it('[core:reminder-schedule] writes one add_reminder activity per reminder, without a revision, and the task\'s revision does not change', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const revision = (await taskState(testDb.db, fx.workspaceId, target.id)).revision;

    await remind(target.id, beforeDue(1, '09:00'));

    expect(await reminderActivity(target.id)).toEqual([
      { operation: 'add_reminder', revision: null, before: null, after: { kind: 'before_due', daysBefore: 1, time: '09:00' }, actorId: fx.actorId },
    ]);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(revision);
  });

  it('[core:reminder-schedule] the same key returns the stored response without writing another reminder; another request with that key is conflict', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const trigger = atTrigger(at(60 * MINUTE));

    const first = await core.createReminder(fx.ctx, target.id, trigger, 'schedule-1', NOW);
    const again = await core.createReminder(fx.ctx, target.id, trigger, 'schedule-1', NOW);
    const other = await domainErrorOf(core.createReminder(fx.ctx, target.id, atTrigger(at(120 * MINUTE)), 'schedule-1', NOW));

    expect(first.replayed).toBe(false);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(other).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await core.listReminders(fx.ctx, target.id)).items).toHaveLength(1);
    expect(await reminderActivity(target.id)).toHaveLength(1);
  });

  it('[core:reminder-schedule] refusals write nothing: an instant in the past, before_due without a due date, an archived task, a deleted one, one from another workspace, and an agent', async () => {
    const dated = await task({ dueDate: '2026-11-20' });
    const undated = await task();
    const archived = await task({ dueDate: '2026-11-20' });
    await archiveTask(testDb.db, archived.id);
    const deleted = await task({ dueDate: '2026-11-20' });
    await deleteTask(testDb.db, deleted.id);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Unrelated', dueDate: '2026-11-20' });
    const before = await fingerprint();
    const entries = await idempotencyEntries(testDb.db, fx.workspaceId);

    const refusals = [
      await domainErrorOf(core.createReminder(fx.ctx, dated.id, atTrigger(at(-MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, dated.id, atTrigger(NOW), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, dated.id, beforeDue(10, '09:00'), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, undated.id, beforeDue(1, '09:00'), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, archived.id, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, deleted.id, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, foreign.id, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, dated.id, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, 'neither-id-nor-ref', atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, dated.id, { kind: 'before_due', daysBefore: 1, time: '24:00' }, key(), NOW)),
    ];

    expect(refusals).toEqual([
      { kind: 'validation', issues: [{ path: ['trigger', 'at'], code: 'in_the_past' }] },
      { kind: 'validation', issues: [{ path: ['trigger', 'at'], code: 'in_the_past' }] },
      { kind: 'validation', issues: [{ path: ['trigger', 'time'], code: 'in_the_past' }] },
      { kind: 'validation', issues: [{ path: ['trigger'], code: 'due_date_required' }] },
      { kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'forbidden' },
      { kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] },
      { kind: 'validation', issues: [{ path: ['trigger', 'time'], code: 'invalid_format' }] },
    ]);
    expect(await fingerprint()).toEqual(before);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(entries);
  });

  it('[core:reminder-schedule] the list of reminders is the person\'s only: an agent is forbidden; an archived, deleted or foreign task is not_found', async () => {
    const archived = await task();
    await archiveTask(testDb.db, archived.id);
    const deleted = await task();
    await deleteTask(testDb.db, deleted.id);

    expect(await domainErrorOf(core.listReminders({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, archived.id))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.listReminders(fx.ctx, archived.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listReminders(fx.ctx, deleted.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listReminders(fx.ctx, 'TASK-999999'))).toEqual({ kind: 'not_found', resource: 'task' });
  });
});

describe('[core:reminder-reschedule] changing the due date moves the reminder', () => {
  it('[core:reminder-reschedule] changing or removing the due date moves or clears before_due; at does not move', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const byDue = await remind(target.id, beforeDue(1, '09:00'));
    const byInstant = await remind(target.id, atTrigger('2026-11-18T13:00:00.000Z'));

    await update(target.id, { dueDate: '2026-12-01' });
    expect(await fireAtOf(byDue.id)).toBe('2026-11-30T12:00:00.000Z');
    expect(await fireAtOf(byInstant.id)).toBe('2026-11-18T13:00:00.000Z');

    await update(target.id, { dueDate: null });
    expect(await fireAtOf(byDue.id)).toBeNull();
    expect((await row(byDue.id)).state).toBe('scheduled');
    expect(await fireAtOf(byInstant.id)).toBe('2026-11-18T13:00:00.000Z');

    await update(target.id, { dueDate: '2026-11-25' });
    expect(await fireAtOf(byDue.id)).toBe('2026-11-24T12:00:00.000Z');
    const updatedAt = (await testDb.db.select({ updatedAt: reminders.updatedAt }).from(reminders).where(eq(reminders.id, byDue.id)))[0]?.updatedAt;
    await update(target.id, { title: 'Another title' });
    expect((await testDb.db.select({ updatedAt: reminders.updatedAt }).from(reminders).where(eq(reminders.id, byDue.id)))[0]?.updatedAt).toEqual(updatedAt);
  });

  it('[core:reminder-reschedule] reminders already sent do not change when the due date changes', async () => {
    const target = await task({ dueDate: '2026-11-16' });
    const sent = await remind(target.id, beforeDue(0, '09:01'));
    await dispatchDueReminders(testDb.db, fx.workspaceId, new Date('2026-11-16T12:02:00.000Z'), { lastAttempt: false });
    const delivered = await row(sent.id);

    await update(target.id, { dueDate: '2026-12-10' });

    expect(delivered.state).toBe('sent');
    expect(await row(sent.id)).toEqual(delivered);
  });
});

describe('[core:reminder-timezone-and-dst] the profile\'s time zone and daylight saving time', () => {
  it('[core:reminder-timezone-and-dst] the before_due of an author in America/New_York stays right across the clock change', async () => {
    await setTimeZone(fx.actorId, 'America/New_York');
    const early = new Date('2026-01-01T00:00:00.000Z');
    const afterChange = await task({ dueDate: '2026-03-09' });
    const beforeChange = await task({ dueDate: '2026-03-08' });

    const inEdt = await remind(afterChange.id, beforeDue(1, '09:00'), fx.ctx, early);
    const inEst = await remind(beforeChange.id, beforeDue(1, '09:00'), fx.ctx, early);
    const inGap = await remind(afterChange.id, beforeDue(1, '02:30'), fx.ctx, early);

    expect(inEdt.fireAt).toBe('2026-03-08T13:00:00.000Z');
    expect(inEst.fireAt).toBe('2026-03-07T14:00:00.000Z');
    expect(inGap.fireAt).toBe('2026-03-08T07:30:00.000Z');
  });

  it('[core:reminder-timezone-and-dst] changing the profile\'s time zone recalculates the author\'s scheduled before_due in every workspace; at and other people\'s stay', async () => {
    const userId = await userIdOf(fx.actorId);
    const second = await createCoreFixture(testDb.db, 'Second workspace of the same person');
    await testDb.db.insert(workspaceMembers).values({ workspaceId: second.workspaceId, userId });
    const [secondActor] = await testDb.db.insert(actors).values({ workspaceId: second.workspaceId, kind: 'user', userId, name: 'The same person' }).returning({ id: actors.id });
    if (secondActor === undefined) throw new Error('actor missing');
    const secondCtx = { workspaceId: second.workspaceId, actorId: secondActor.id };
    const here = await task({ dueDate: '2026-11-20' });
    const there = await createTaskViaCore(testDb.db, { workspaceId: second.workspaceId, actorId: secondActor.id, listId: second.listId, title: 'Over there', dueDate: '2026-11-20' });
    const someoneElse = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });

    const mineHere = await remind(here.id, beforeDue(1, '09:00'));
    const mineThere = await remind(there.id, beforeDue(1, '09:00'), secondCtx);
    const instant = await remind(here.id, atTrigger('2026-11-18T13:00:00.000Z'));
    const theirs = await remind(here.id, beforeDue(1, '09:00'), { workspaceId: fx.workspaceId, actorId: someoneElse.actor.id });

    await core.updateProfile(UserId.parse(userId), { timezone: 'Europe/Lisbon' });

    expect(await fireAtOf(mineHere.id)).toBe('2026-11-19T09:00:00.000Z');
    expect(await fireAtOf(mineThere.id)).toBe('2026-11-19T09:00:00.000Z');
    expect(await fireAtOf(instant.id)).toBe('2026-11-18T13:00:00.000Z');
    expect(await fireAtOf(theirs.id)).toBe('2026-11-19T12:00:00.000Z');
  });
});

describe('[core:reminder-closed-task] a closed, archived or deleted task does not fire', () => {
  it('[core:reminder-closed-task] closing via update_task clears fire_at (it stays scheduled) and reopening brings it back', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, beforeDue(1, '09:00'));

    await update(target.id, { statusId: fx.statusIds.closed });
    expect(await row(reminder.id)).toMatchObject({ fireAt: null, state: 'scheduled' });
    expect((await core.listReminders(fx.ctx, target.id)).items[0]?.fireAt).toBeNull();

    await update(target.id, { statusId: fx.statusIds.active });
    expect(await fireAtOf(reminder.id)).toBe('2026-11-19T12:00:00.000Z');
  });

  it('[core:reminder-closed-task] scheduling on a closed task stores the scheduled reminder with a null fire_at', async () => {
    const closed = await task({ dueDate: '2026-11-20', statusId: fx.statusIds.closed });

    const reminder = await remind(closed.id, beforeDue(1, '09:00'));

    expect(reminder).toMatchObject({ state: 'scheduled', fireAt: null });
  });

  it('[core:reminder-closed-task] closing via reorder_task clears it, and moving from one open column to another open one keeps it', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, atTrigger('2026-11-18T13:00:00.000Z'));
    const reorder = async (statusId: string) => {
      const current = await core.getTask(fx.ctx, target.id);
      await core.reorderTask(fx.ctx, { taskId: target.id, expectedRevision: current.revision, statusId, beforeTaskId: null, afterTaskId: null }, key());
    };

    await reorder(fx.statusIds.active);
    expect(await fireAtOf(reminder.id)).toBe('2026-11-18T13:00:00.000Z');
    await reorder(fx.statusIds.closed);
    expect(await fireAtOf(reminder.id)).toBeNull();
    await reorder(fx.statusIds.notStarted);
    expect(await fireAtOf(reminder.id)).toBe('2026-11-18T13:00:00.000Z');
  });

  it('[core:reminder-closed-task] moving with statusMap to a closed status clears it (subtask too), and undoing the move brings it back', async () => {
    const parent = await task({ dueDate: '2026-11-20' });
    const child = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Child', parentTaskId: parent.id, dueDate: '2026-11-21' });
    const onParent = await remind(parent.id, beforeDue(1, '09:00'));
    const onChild = await remind(child.id, beforeDue(1, '09:00'));
    const destination = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Dead file', position: 'b0' });

    const moved = await core.moveTasks(
      fx.ctx,
      {
        tasks: [{ taskId: parent.id, expectedRevision: 1 }],
        toListId: destination.list.id,
        statusMap: [{ fromStatusId: fx.statusIds.notStarted, toStatusId: destination.closed.id }],
      },
      key(),
    );
    expect(await fireAtOf(onParent.id)).toBeNull();
    expect(await fireAtOf(onChild.id)).toBeNull();

    const revision = moved.response.moved.find((item) => item.id === parent.id)?.revision ?? 0;
    await core.undoMoveTasks(fx.ctx, { moves: [{ taskId: parent.id, revision }] }, key());
    expect(await fireAtOf(onParent.id)).toBe('2026-11-19T12:00:00.000Z');
    expect(await fireAtOf(onChild.id)).toBe('2026-11-20T12:00:00.000Z');
  });

  it('[core:reminder-closed-task] a task archived by the session undo does not fire', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = await core.createTask(grant.ctx, { listId: fx.listId, title: 'Created by the agent', dueDate: '2026-11-20' }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    const reminder = await remind(created.response.id, atTrigger('2026-11-18T13:00:00.000Z'));

    await core.undoAgentSession(fx.ctx, grant.sessionId, key());

    expect(await row(reminder.id)).toMatchObject({ fireAt: null, state: 'scheduled' });
    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, new Date('2026-11-18T13:05:00.000Z'), { lastAttempt: false });
    expect(result).toEqual({ sent: 0, recovered: 0, skipped: 0, failed: 0 });
  });

  it('[core:reminder-closed-task] the dispatch clears on its own the stale fire_at (task archived or deleted from outside), without a notification', async () => {
    const archived = await task({ dueDate: '2026-11-20' });
    const deleted = await task({ dueDate: '2026-11-20' });
    const onArchived = await remind(archived.id, atTrigger(at(MINUTE)));
    const onDeleted = await remind(deleted.id, atTrigger(at(MINUTE)));
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, at(2 * MINUTE), { lastAttempt: false });

    expect(result).toEqual({ sent: 0, recovered: 0, skipped: 2, failed: 0 });
    expect(await row(onArchived.id)).toMatchObject({ fireAt: null, state: 'scheduled', sentAt: null });
    expect(await row(onDeleted.id)).toMatchObject({ fireAt: null, state: 'scheduled' });
    expect(await testDb.db.select().from(notifications).where(eq(notifications.workspaceId, fx.workspaceId))).toEqual([]);
  });
});

describe('[core:reminder-cancel] removing a reminder', () => {
  it('[core:reminder-cancel] removing prevents the dispatch and makes it disappear from the list; repeating with another key is not_found, and with the same key it returns the response', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, atTrigger(at(MINUTE)));

    const removed = await core.deleteReminder(fx.ctx, reminder.id, 'remove-1', NOW);
    const replay = await core.deleteReminder(fx.ctx, reminder.id, 'remove-1', NOW);
    const again = await domainErrorOf(core.deleteReminder(fx.ctx, reminder.id, 'remove-2', NOW));
    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, at(2 * MINUTE), { lastAttempt: false });

    expect(removed).toEqual({ response: { id: reminder.id }, replayed: false });
    expect(replay).toEqual({ response: { id: reminder.id }, replayed: true });
    expect(again).toEqual({ kind: 'not_found', resource: 'reminder' });
    expect(result.sent + result.recovered).toBe(0);
    expect((await row(reminder.id)).deletedAt).toEqual(NOW);
    expect((await core.listReminders(fx.ctx, target.id)).items).toEqual([]);
  });

  it('[core:reminder-cancel] removing an already sent reminder keeps the notification', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, atTrigger(at(MINUTE)));
    await dispatchDueReminders(testDb.db, fx.workspaceId, at(2 * MINUTE), { lastAttempt: false });

    await core.deleteReminder(fx.ctx, reminder.id, key(), at(3 * MINUTE));

    expect((await core.listNotifications(fx.ctx, {})).items.map((item) => item.taskId)).toEqual([target.id]);
    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: 1 });
  });

  it('[core:reminder-cancel] a deleted task\'s reminder is not_found; an invalid id is validation; an agent is forbidden', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, atTrigger(at(MINUTE)));
    await deleteTask(testDb.db, target.id);

    expect(await domainErrorOf(core.deleteReminder(fx.ctx, reminder.id, key(), NOW))).toEqual({ kind: 'not_found', resource: 'reminder' });
    expect(await domainErrorOf(core.deleteReminder(fx.ctx, 'x', key(), NOW))).toEqual({ kind: 'validation', issues: [{ path: ['reminderId'], code: 'invalid_format' }] });
    expect(await domainErrorOf(core.deleteReminder({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, reminder.id, key(), NOW))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:reminder-retry] retrying what failed', () => {
  it('[core:reminder-retry] only failed goes back to scheduled, with fire_at = now, and the error and attempts cleared', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const reminder = await remind(target.id, atTrigger(at(MINUTE)));
    await testDb.db.update(reminders).set({ state: 'failed', errorCode: 'dispatch_failed', attempts: 6 }).where(eq(reminders.id, reminder.id));
    const later = at(30 * MINUTE);

    const retried = await core.retryReminder(fx.ctx, reminder.id, 'retry-1', later);
    const replay = await core.retryReminder(fx.ctx, reminder.id, 'retry-1', later);

    expect(retried.response).toEqual({ ...reminder, fireAt: later.toISOString(), state: 'scheduled', sentAt: null, errorCode: null });
    expect(replay).toEqual({ response: retried.response, replayed: true });
    expect(await row(reminder.id)).toMatchObject({ state: 'scheduled', fireAt: later, errorCode: null, attempts: 0, sentAt: null });
  });

  it('[core:reminder-retry] scheduled, sent and recovered give not_failed, without writing anything', async () => {
    const target = await task({ dueDate: '2026-11-20' });
    const scheduled = await remind(target.id, atTrigger(at(60 * MINUTE)));
    const sent = await remind(target.id, atTrigger(at(MINUTE)));
    const recovered = await remind(target.id, atTrigger(at(2 * MINUTE)));
    await dispatchDueReminders(testDb.db, fx.workspaceId, at(3 * MINUTE), { lastAttempt: false });
    await testDb.db.update(reminders).set({ state: 'recovered' }).where(eq(reminders.id, recovered.id));
    const before = await fingerprint();

    for (const id of [scheduled.id, sent.id, recovered.id]) {
      expect(await domainErrorOf(core.retryReminder(fx.ctx, id, key(), NOW))).toEqual({ kind: 'validation', issues: [{ path: ['reminderId'], code: 'not_failed' }] });
    }
    expect(await fingerprint()).toEqual(before);
  });
});

describe('[core:reminder-other-workspace] isolation between workspaces', () => {
  it('[core:reminder-other-workspace] creating, listing, removing, retrying and marking as read with ids from another workspace is not_found, without writing anything', async () => {
    const other = await createCoreFixture(testDb.db, 'Foreign workspace of the reminders');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Unrelated', dueDate: '2026-11-20' });
    const foreignReminder = (await core.createReminder(other.ctx, foreignTask.id, atTrigger(at(MINUTE)), key(), NOW)).response;
    const failed = (await core.createReminder(other.ctx, foreignTask.id, atTrigger(at(2 * MINUTE)), key(), NOW)).response;
    await dispatchDueReminders(testDb.db, other.workspaceId, at(MINUTE + 1000), { lastAttempt: false });
    await testDb.db.update(reminders).set({ state: 'failed', errorCode: 'dispatch_failed' }).where(eq(reminders.id, failed.id));
    const [foreignNotification] = (await core.listNotifications(other.ctx, {})).items;
    if (foreignNotification === undefined) throw new Error('notification missing');
    const before = await fingerprint();

    const refusals = [
      await domainErrorOf(core.createReminder(fx.ctx, foreignTask.id, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.createReminder(fx.ctx, foreignTask.ref, atTrigger(at(MINUTE)), key(), NOW)),
      await domainErrorOf(core.listReminders(fx.ctx, foreignTask.id)),
      await domainErrorOf(core.deleteReminder(fx.ctx, foreignReminder.id, key(), NOW)),
      await domainErrorOf(core.retryReminder(fx.ctx, failed.id, key(), NOW)),
      await domainErrorOf(core.markNotificationRead(fx.ctx, foreignNotification.id, key(), NOW)),
      await domainErrorOf(core.markTaskNotificationsRead(fx.ctx, foreignTask.id, key(), NOW)),
    ];

    expect(refusals).toEqual([
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'task' },
      { kind: 'not_found', resource: 'reminder' },
      { kind: 'not_found', resource: 'reminder' },
      { kind: 'not_found', resource: 'notification' },
      { kind: 'not_found', resource: 'task' },
    ]);
    expect(await core.markAllNotificationsRead(fx.ctx, key(), NOW)).toMatchObject({ response: { marked: 0 } });
    expect(await core.countUnreadNotifications(other.ctx)).toEqual({ unread: 1 });
    const after = await fingerprint();
    expect({ ...after, idempotency_keys: before['idempotency_keys'] }).toEqual(before);
  });

  it('[core:reminder-other-workspace] the dispatch of one workspace does not touch the reminders of another', async () => {
    const other = await createCoreFixture(testDb.db, 'Neighbor workspace');
    const mine = await task({ dueDate: '2026-11-20' });
    const theirs = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Neighbor' });
    const myReminder = await remind(mine.id, atTrigger(at(MINUTE)));
    const theirReminder = (await core.createReminder(other.ctx, theirs.id, atTrigger(at(MINUTE)), key(), NOW)).response;

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, at(2 * MINUTE), { lastAttempt: false });

    expect(result.sent).toBe(1);
    expect((await row(myReminder.id)).state).toBe('sent');
    expect(await row(theirReminder.id)).toMatchObject({ state: 'scheduled', sentAt: null });
    expect(await testDb.db.select().from(notifications).where(eq(notifications.workspaceId, other.workspaceId))).toEqual([]);
  });
});
