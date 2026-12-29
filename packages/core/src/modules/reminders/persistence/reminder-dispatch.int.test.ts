import { JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { notifications, reminders } from '@physalis/db';
import {
  createCoreFixture,
  createTaskViaCore,
  holdLock,
  insertNotificationRow,
  insertReminderRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore } from '../../../create-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import type { JobContext, JobLog } from '../../../queue/index.ts';
import {
  cleanupNotifications,
  CLEANUP_BATCH_SIZE,
  DISPATCH_BATCH_SIZE,
  dispatchDueReminders,
  ReminderDispatchError,
  workspacesWithDueReminders,
  workspacesWithExpiredNotifications,
} from './reminder-dispatch.ts';

let testDb: TestDb;
let bindings: JobBindings;
let clock = new Date('2026-11-15T12:00:00.000Z');
let fx: CoreFixture;

const NOW = new Date('2026-11-15T12:00:00.000Z');
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  bindings = openJobBindings(testDb.connectionString, { now: () => clock });
});

afterAll(async () => {
  await bindings.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the dispatch');
});

async function task(title = 'Task of the dispatch') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function scheduled(itemId: string, fireAt: Date, workspace: CoreFixture = fx) {
  return insertReminderRow(testDb.db, { workspaceId: workspace.workspaceId, itemId, authorActorId: workspace.actorId, triggerKind: 'at', daysBefore: null, timeOfDay: null, at: fireAt, fireAt });
}

async function reminderRows(ids: readonly string[]) {
  return testDb.db
    .select({ id: reminders.id, state: reminders.state, sentAt: reminders.sentAt, firedFor: reminders.firedFor, fireAt: reminders.fireAt, attempts: reminders.attempts, errorCode: reminders.errorCode })
    .from(reminders)
    .where(inArray(reminders.id, [...ids]))
    .orderBy(asc(reminders.id));
}

async function notificationRows(workspaceId: string = fx.workspaceId) {
  return testDb.db
    .select({ reminderId: notifications.reminderId, fireAt: notifications.fireAt, sentAt: notifications.sentAt, recovered: notifications.recovered, recipient: notifications.recipientActorId, itemId: notifications.itemId })
    .from(notifications)
    .where(eq(notifications.workspaceId, workspaceId))
    .orderBy(asc(notifications.reminderId), asc(notifications.fireAt));
}

function silentLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

function jobContext(jobId: string, lastAttempt = false, log: JobLog = silentLog()): JobContext {
  return { jobId, queue: 'reminders.dispatch', attempt: 1, lastAttempt, signal: new AbortController().signal, log };
}

const payload = (workspaceId: string = fx.workspaceId) => ({ version: JOB_PAYLOAD_VERSION, workspaceId });

function dispatchHandler() {
  const handler = bindings.handlers.find((candidate) => candidate.queue === 'reminders.dispatch');
  if (handler === undefined) throw new Error('handler missing');
  return handler;
}

async function refuseNotificationsOf(itemId: string): Promise<() => Promise<void>> {
  const name = `refusal_${randomUUID().replaceAll('-', '')}`;
  await testDb.pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.item_id = '${itemId}' THEN RAISE EXCEPTION 'Zephyrus refused %', NEW.item_id; END IF; RETURN NEW; END $$`);
  await testDb.pool.query(`CREATE TRIGGER ${name} BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  return async () => {
    await testDb.pool.query(`DROP TRIGGER ${name} ON notifications`);
    await testDb.pool.query(`DROP FUNCTION ${name}()`);
  };
}

describe('[core:reminder-fires-once] each reminder fires once', () => {
  it('[core:reminder-fires-once] the same job run twice and another job with a different id give one notification and one transition only', async () => {
    const target = await task();
    const reminder = await scheduled(target.id, at(-MINUTE));
    clock = NOW;

    await dispatchHandler().execute(payload(), jobContext('job-a'));
    const [afterFirst] = await reminderRows([reminder.id]);
    clock = at(5 * MINUTE);
    await dispatchHandler().execute(payload(), jobContext('job-a'));
    await Promise.all([dispatchHandler().execute(payload(), jobContext('job-b')), dispatchHandler().execute(payload(), jobContext('job-c'))]);

    expect(afterFirst).toMatchObject({ state: 'sent', sentAt: NOW, firedFor: at(-MINUTE), fireAt: at(-MINUTE) });
    expect(await reminderRows([reminder.id])).toEqual([afterFirst]);
    expect(await notificationRows()).toEqual([
      { reminderId: reminder.id, fireAt: at(-MINUTE), sentAt: NOW, recovered: false, recipient: fx.actorId, itemId: target.id },
    ]);
  });

  it('[core:reminder-fires-once] the notification that already exists for the reminder and the due time does not repeat: the natural key decides', async () => {
    const target = await task();
    const reminder = await scheduled(target.id, at(-MINUTE));
    await insertNotificationRow(testDb.db, { workspaceId: fx.workspaceId, recipientActorId: fx.actorId, itemId: target.id, reminderId: reminder.id, fireAt: at(-MINUTE), sentAt: at(-MINUTE) });

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false });

    expect(result).toEqual({ sent: 1, recovered: 0, skipped: 0, failed: 0 });
    expect(await notificationRows()).toHaveLength(1);
    expect((await reminderRows([reminder.id]))[0]).toMatchObject({ state: 'sent', firedFor: at(-MINUTE), sentAt: NOW });
  });

  it('[core:reminder-fires-once] more than one batch (100 per transaction) delivers them all, by fire_at, and the one not yet due stays', async () => {
    const target = await task();
    const due = [];
    for (let index = 0; index < DISPATCH_BATCH_SIZE + 20; index += 1) due.push(await scheduled(target.id, at(-index * 1000 - 1000)));
    const future = await scheduled(target.id, at(MINUTE));

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false });

    expect(result.sent).toBe(DISPATCH_BATCH_SIZE + 20);
    expect((await reminderRows(due.map((item) => item.id))).every((item) => item.state === 'sent')).toBe(true);
    expect((await reminderRows([future.id]))[0]?.state).toBe('scheduled');
    expect(await notificationRows()).toHaveLength(DISPATCH_BATCH_SIZE + 20);
  });
});

describe('[core:reminder-recovered] the late notice is recovered', () => {
  it('[core:reminder-recovered] a delay of up to 10 min is sent; above that, recovered; the notification keeps the due time and the sent time', async () => {
    const target = await task();
    const onTime = await scheduled(target.id, at(-10 * MINUTE));
    const late = await scheduled(target.id, at(-10 * MINUTE - 1000));

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false });

    expect(result).toEqual({ sent: 1, recovered: 1, skipped: 0, failed: 0 });
    const rows = new Map((await reminderRows([onTime.id, late.id])).map((item) => [item.id, item]));
    expect(rows.get(onTime.id)).toMatchObject({ state: 'sent', sentAt: NOW, firedFor: at(-10 * MINUTE) });
    expect(rows.get(late.id)).toMatchObject({ state: 'recovered', sentAt: NOW, firedFor: at(-10 * MINUTE - 1000) });
    const sent = new Map((await notificationRows()).map((item) => [item.reminderId, item]));
    expect(sent.get(onTime.id)).toMatchObject({ fireAt: at(-10 * MINUTE), sentAt: NOW, recovered: false });
    expect(sent.get(late.id)).toMatchObject({ fireAt: at(-10 * MINUTE - 1000), sentAt: NOW, recovered: true });
  });

  it('[core:reminder-recovered] a task reopened with the time already past is delivered in the next dispatch, recovered only with more than 10 min of delay', async () => {
    const core = createCore(testDb.db);
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Reopened', statusId: fx.statusIds.closed });
    const reminder = (await core.createReminder(fx.ctx, target.id, { kind: 'at', at: at(MINUTE).toISOString() }, randomUUID(), NOW)).response;
    expect(reminder.fireAt).toBeNull();

    await core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: 1, changes: { statusId: fx.statusIds.active } }, randomUUID(), at(30 * MINUTE));
    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, at(30 * MINUTE), { lastAttempt: false });

    expect(result).toEqual({ sent: 0, recovered: 1, skipped: 0, failed: 0 });
    expect((await notificationRows())[0]).toMatchObject({ fireAt: at(MINUTE), sentAt: at(30 * MINUTE), recovered: true });
  });
});

describe('[core:reminder-two-dispatchers] concurrent dispatches', () => {
  it('[core:reminder-two-dispatchers] two concurrent dispatches over 40 due reminders each deliver each one once, with no repeats', async () => {
    const target = await task();
    const due = [];
    for (let index = 0; index < 40; index += 1) due.push(await scheduled(target.id, at(-index * 1000 - 1000)));

    const [first, second] = await Promise.all([
      dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false }),
      dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false }),
    ]);

    expect(first.sent + second.sent).toBe(40);
    expect(first.failed + second.failed).toBe(0);
    const sent = await notificationRows();
    expect(sent).toHaveLength(40);
    expect(new Set(sent.map((item) => item.reminderId)).size).toBe(40);
    expect((await reminderRows(due.map((item) => item.id))).every((item) => item.state === 'sent')).toBe(true);
  });

  it('[core:reminder-two-dispatchers] the dispatch skips the reminders locked by another, without waiting, and the next one delivers them', async () => {
    const target = await task();
    const due = [];
    for (let index = 0; index < 10; index += 1) due.push(await scheduled(target.id, at(-index * 1000 - 1000)));
    const lockedIds = due.slice(0, 4).map((item) => item.id);
    const held = await holdLock(testDb.db, (tx) => tx.select({ id: reminders.id }).from(reminders).where(inArray(reminders.id, lockedIds)).for('update'));

    const result = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false }).finally(() => held.release());
    const rest = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false });

    expect(result.sent).toBe(6);
    expect(rest.sent).toBe(4);
    expect(await notificationRows()).toHaveLength(10);
  });
});

describe('[core:reminder-failure] the reminder whose delivery fails', () => {
  it('[core:reminder-failure] one item\'s failure adds an attempt and the batch goes on; on the last attempt it becomes failed with dispatch_failed', async () => {
    const good = await task('Good');
    const bad = await task('Bad');
    const ok = await scheduled(good.id, at(-MINUTE));
    const failing = await scheduled(bad.id, at(-MINUTE));
    const drop = await refuseNotificationsOf(bad.id);
    try {
      const first = await dispatchDueReminders(testDb.db, fx.workspaceId, NOW, { lastAttempt: false });
      const [afterFirst] = await reminderRows([failing.id]);
      const last = await dispatchDueReminders(testDb.db, fx.workspaceId, at(MINUTE), { lastAttempt: true });

      expect(first).toEqual({ sent: 1, recovered: 0, skipped: 0, failed: 1 });
      expect(afterFirst).toMatchObject({ state: 'scheduled', attempts: 1, errorCode: null });
      expect(last).toEqual({ sent: 0, recovered: 0, skipped: 0, failed: 1 });
      expect((await reminderRows([failing.id]))[0]).toMatchObject({ state: 'failed', attempts: 2, errorCode: 'dispatch_failed', sentAt: null });
      expect((await reminderRows([ok.id]))[0]?.state).toBe('sent');
      expect((await notificationRows()).map((item) => item.reminderId)).toEqual([ok.id]);
    } finally {
      await drop();
    }
  });

  it('[core:reminder-failure] the handler throws ReminderDispatchError (fixed message) when one failed, and writes the log without the database message', async () => {
    const bad = await task('Bad in the handler');
    await scheduled(bad.id, at(-MINUTE));
    clock = NOW;
    const log = silentLog();
    const drop = await refuseNotificationsOf(bad.id);
    try {
      const failure = dispatchHandler().execute(payload(), jobContext('job-failure', false, log));
      await expect(failure).rejects.toBeInstanceOf(ReminderDispatchError);
      await expect(failure).rejects.toThrow('reminders did not go out in this attempt');
    } finally {
      await drop();
    }
    expect(log.lines).toEqual([{ level: 'warn', message: 'reminders did not go out', job_queue: 'reminders.dispatch', job_id: 'job-failure', job_attempt: 1, failed_count: 1 }]);
    expect(JSON.stringify(log.lines)).not.toContain('Zephyrus');
  });
});

describe('[core:notifications-cleanup] the cleanup of old notifications', () => {
  it('[core:notifications-cleanup] only those older than 90 days are removed, read or not, only in the job\'s workspace; the reminder stays; repeating does nothing', async () => {
    const other = await createCoreFixture(testDb.db, 'Neighbor workspace of the cleanup');
    const target = await task();
    const otherTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Neighbor' });
    const reminder = await scheduled(target.id, at(DAY));
    const otherReminder = await scheduled(otherTask.id, at(DAY), other);
    const notify = (workspace: CoreFixture, itemId: string, reminderId: string, ageDays: number, read: boolean) =>
      insertNotificationRow(testDb.db, {
        workspaceId: workspace.workspaceId,
        recipientActorId: workspace.actorId,
        itemId,
        reminderId,
        fireAt: at(-ageDays * DAY),
        sentAt: at(-ageDays * DAY),
        createdAt: at(-ageDays * DAY),
        readAt: read ? at(-ageDays * DAY) : null,
      });
    await notify(fx, target.id, reminder.id, 91, true);
    await notify(fx, target.id, reminder.id, 120, false);
    const keptRecent = await notify(fx, target.id, reminder.id, 89, false);
    const keptBorder = await notify(fx, target.id, reminder.id, 90, true);
    const keptOther = await notify(other, otherTask.id, otherReminder.id, 200, false);

    expect(await workspacesWithExpiredNotifications(testDb.db, NOW)).toEqual(expect.arrayContaining([WorkspaceId.parse(fx.workspaceId), WorkspaceId.parse(other.workspaceId)]));
    const removed = await cleanupNotifications(testDb.db, fx.workspaceId, NOW);
    const again = await cleanupNotifications(testDb.db, fx.workspaceId, NOW);

    expect(removed).toBe(2);
    expect(again).toBe(0);
    const left = await testDb.db.select({ id: notifications.id }).from(notifications).where(inArray(notifications.workspaceId, [fx.workspaceId, other.workspaceId]));
    expect(left.map((item) => item.id).sort()).toEqual([keptRecent.id, keptBorder.id, keptOther.id].sort());
    expect(await reminderRows([reminder.id])).toHaveLength(1);
  });

  it('[core:notifications-cleanup] deletes in batches of 1,000 until none old is left, through the queue handler', async () => {
    const target = await task();
    const reminder = await scheduled(target.id, at(DAY));
    await testDb.pool.query(
      `INSERT INTO notifications (workspace_id, recipient_actor_id, item_id, reminder_id, fire_at, sent_at, recovered, created_at)
       SELECT $1, $2, $3, $4, $5::timestamptz - (n || ' seconds')::interval, $5::timestamptz, false, $5::timestamptz
         FROM generate_series(1, $6::int) AS n`,
      [fx.workspaceId, fx.actorId, target.id, reminder.id, at(-100 * DAY).toISOString(), CLEANUP_BATCH_SIZE + 5],
    );
    clock = NOW;
    const handler = bindings.handlers.find((candidate) => candidate.queue === 'notifications.cleanup');

    expect(await handler?.execute(payload(), { ...jobContext('cleanup'), queue: 'notifications.cleanup' })).toBe('done');
    expect(await notificationRows()).toEqual([]);
  });
});

describe('[core:reminder-tick] the tick payloads', () => {
  it('[core:reminder-tick] the dispatch tick lists only the workspaces with a due scheduled reminder, one payload per workspace', async () => {
    const other = await createCoreFixture(testDb.db, 'Workspace with nothing overdue');
    const target = await task();
    await scheduled(target.id, at(-MINUTE));
    await scheduled(target.id, at(-2 * MINUTE));
    const otherTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Future' });
    await scheduled(otherTask.id, at(MINUTE), other);

    const workspaces = await workspacesWithDueReminders(testDb.db, NOW);
    const tick = bindings.ticks.find((candidate) => candidate.queue === 'reminders.dispatch');
    const payloads = (await tick?.payloads(NOW)) ?? [];

    expect(workspaces.filter((id) => id === fx.workspaceId)).toHaveLength(1);
    expect(workspaces).not.toContain(other.workspaceId);
    expect(payloads.filter((item) => item.workspaceId === fx.workspaceId)).toEqual([payload()]);
    expect(tick?.everySeconds).toBe(60);
    expect(bindings.ticks.find((candidate) => candidate.queue === 'notifications.cleanup')?.everySeconds).toBe(3600);
    const cleanupTick = bindings.ticks.find((candidate) => candidate.queue === 'notifications.cleanup');
    expect(Array.isArray(await cleanupTick?.payloads(NOW))).toBe(true);
  });
});
