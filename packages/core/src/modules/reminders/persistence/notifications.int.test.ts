import { items, notifications } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  insertReminderRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq, isNull } from 'drizzle-orm';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the notifications');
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

async function task(title: string) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function deliver(itemId: string, fireAt: Date, sentAt: Date, authorActorId: string = fx.actorId) {
  const reminder = await insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId, authorActorId, triggerKind: 'at', daysBefore: null, timeOfDay: null, at: fireAt, fireAt });
  await dispatchDueReminders(testDb.db, fx.workspaceId, sentAt, { lastAttempt: false });
  const [row] = await testDb.db.select({ id: notifications.id }).from(notifications).where(eq(notifications.reminderId, reminder.id));
  if (row === undefined) throw new Error('notification missing');
  return row.id;
}

async function allPages(limit: number): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await core.listNotifications(fx.ctx, { limit, ...(cursor === undefined ? {} : { cursor }) });
    ids.push(...page.items.map((item) => item.id));
    if (page.nextCursor === null) return ids;
    cursor = page.nextCursor;
  }
}

describe('[core:notifications-list] a list and its count', () => {
  it('[core:notifications-list] from the newest sent to the oldest sent, ties broken by id, with the task, the due time and the sent time', async () => {
    const first = await task('First');
    const second = await task('Second');
    const oldest = await deliver(first.id, at(-60 * MINUTE), at(-59 * MINUTE));
    const tieA = await deliver(second.id, at(-30 * MINUTE), at(-5 * MINUTE));
    const tieB = await deliver(first.id, at(-6 * MINUTE), at(-5 * MINUTE));
    const newest = await deliver(second.id, at(-MINUTE), NOW);

    const page = await core.listNotifications(fx.ctx, {});

    const ties = [tieA, tieB].sort().reverse();
    expect(page.items.map((item) => item.id)).toEqual([newest, ...ties, oldest]);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toEqual({
      id: newest,
      taskId: second.id,
      taskRef: second.ref,
      taskTitle: 'Second',
      fireAt: at(-MINUTE).toISOString(),
      sentAt: NOW.toISOString(),
      recovered: false,
      readAt: null,
    });
    expect(page.items.find((item) => item.id === tieA)?.recovered).toBe(true);
  });

  it('[core:notifications-list] pagination neither repeats nor skips, with any limit', async () => {
    const target = await task('Paginated');
    const expected: string[] = [];
    for (let index = 0; index < 7; index += 1) expected.unshift(await deliver(target.id, at(-(20 - index) * MINUTE), at(-(10 - index) * MINUTE)));

    for (const limit of [1, 2, 3, 7, 50]) expect(await allPages(limit)).toEqual(expected);
    const firstPage = await core.listNotifications(fx.ctx, { limit: 3 });
    expect(firstPage.items).toHaveLength(3);
    expect(firstPage.nextCursor).not.toBeNull();
  });

  it('[core:notifications-list] only the recipient\'s; an archived or deleted task disappears from the list and the count, and a restored one comes back', async () => {
    const someoneElse = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const kept = await task('Stays');
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const mine = await deliver(kept.id, at(-3 * MINUTE), at(-2 * MINUTE));
    await deliver(kept.id, at(-3 * MINUTE), at(-2 * MINUTE), someoneElse.actor.id);
    const hidden = await deliver(archived.id, at(-3 * MINUTE), at(-MINUTE));
    await deliver(deleted.id, at(-3 * MINUTE), at(-MINUTE));
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect((await core.listNotifications(fx.ctx, {})).items.map((item) => item.id)).toEqual([mine]);
    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: 1 });
    expect((await core.listNotifications({ workspaceId: fx.workspaceId, actorId: someoneElse.actor.id }, {})).items).toHaveLength(1);

    await testDb.db.update(items).set({ archivedAt: null }).where(eq(items.id, archived.id));
    expect((await core.listNotifications(fx.ctx, {})).items.map((item) => item.id)).toEqual([hidden, mine]);
    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: 2 });
  });

  it('[core:notifications-list] the count is that of the unread ones in the list; a tampered cursor is validation; an agent is forbidden', async () => {
    const target = await task('Counted');
    const read = await deliver(target.id, at(-3 * MINUTE), at(-2 * MINUTE));
    await deliver(target.id, at(-2 * MINUTE), at(-MINUTE));
    await core.markNotificationRead(fx.ctx, read, key(), NOW);
    const listed = (await core.listNotifications(fx.ctx, {})).items;
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };

    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: listed.filter((item) => item.readAt === null).length });
    expect(await domainErrorOf(core.listNotifications(fx.ctx, { cursor: 'tampered' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    expect(await domainErrorOf(core.listNotifications(agent, {}))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.countUnreadNotifications(agent))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:notifications-read] marking as read', () => {
  it('[core:notifications-read] marking one counts 1 and, repeated with another key, 0; the same key returns the stored response', async () => {
    const target = await task('Read');
    const id = await deliver(target.id, at(-2 * MINUTE), at(-MINUTE));

    const first = await core.markNotificationRead(fx.ctx, id, 'read-1', NOW);
    const replay = await core.markNotificationRead(fx.ctx, id, 'read-1', at(MINUTE));
    const again = await core.markNotificationRead(fx.ctx, id, 'read-2', at(MINUTE));

    expect(first).toEqual({ response: { marked: 1 }, replayed: false });
    expect(replay).toEqual({ response: { marked: 1 }, replayed: true });
    expect(again).toEqual({ response: { marked: 0 }, replayed: false });
    expect((await core.listNotifications(fx.ctx, {})).items[0]?.readAt).toBe(NOW.toISOString());
  });

  it('[core:notifications-read] marking a task\'s notifications only changes the unread ones of that task; marking all changes the ones left', async () => {
    const opened = await task('Open one');
    const other = await task('Other');
    await deliver(opened.id, at(-3 * MINUTE), at(-2 * MINUTE));
    await deliver(opened.id, at(-2 * MINUTE), at(-MINUTE));
    await deliver(other.id, at(-2 * MINUTE), at(-MINUTE));

    const byTask = await core.markTaskNotificationsRead(fx.ctx, opened.ref, key(), NOW);
    const byTaskAgain = await core.markTaskNotificationsRead(fx.ctx, opened.id, key(), NOW);
    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: 1 });
    const all = await core.markAllNotificationsRead(fx.ctx, key(), NOW);
    const allAgain = await core.markAllNotificationsRead(fx.ctx, key(), NOW);

    expect(byTask.response).toEqual({ marked: 2 });
    expect(byTaskAgain.response).toEqual({ marked: 0 });
    expect(all.response).toEqual({ marked: 1 });
    expect(allAgain.response).toEqual({ marked: 0 });
    expect(await core.countUnreadNotifications(fx.ctx)).toEqual({ unread: 0 });
  });

  it('[core:notifications-read] marking all does not touch another person\'s, nor one of an archived task', async () => {
    const someoneElse = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const kept = await task('Visible');
    const archived = await task('Archived one');
    await deliver(kept.id, at(-2 * MINUTE), at(-MINUTE));
    await deliver(kept.id, at(-2 * MINUTE), at(-MINUTE), someoneElse.actor.id);
    await deliver(archived.id, at(-2 * MINUTE), at(-MINUTE));
    await archiveTask(testDb.db, archived.id);

    expect((await core.markAllNotificationsRead(fx.ctx, key(), NOW)).response).toEqual({ marked: 1 });
    const unread = await testDb.db.select({ id: notifications.id }).from(notifications).where(isNull(notifications.readAt));
    expect(unread.length).toBeGreaterThanOrEqual(2);
    expect(await core.countUnreadNotifications({ workspaceId: fx.workspaceId, actorId: someoneElse.actor.id })).toEqual({ unread: 1 });
  });

  it('[core:notifications-read] a notification the person cannot see is not_found; so is one of an archived or nonexistent task; an agent is forbidden', async () => {
    const someoneElse = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const kept = await task('Theirs');
    const archived = await task('Archived one');
    const theirs = await deliver(kept.id, at(-2 * MINUTE), at(-MINUTE), someoneElse.actor.id);
    const onArchived = await deliver(archived.id, at(-2 * MINUTE), at(-MINUTE));
    await archiveTask(testDb.db, archived.id);
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };

    expect(await domainErrorOf(core.markNotificationRead(fx.ctx, theirs, key(), NOW))).toEqual({ kind: 'not_found', resource: 'notification' });
    expect(await domainErrorOf(core.markNotificationRead(fx.ctx, onArchived, key(), NOW))).toEqual({ kind: 'not_found', resource: 'notification' });
    expect(await domainErrorOf(core.markNotificationRead(fx.ctx, randomUUID(), key(), NOW))).toEqual({ kind: 'not_found', resource: 'notification' });
    expect(await domainErrorOf(core.markNotificationRead(fx.ctx, 'x', key(), NOW))).toEqual({ kind: 'validation', issues: [{ path: ['notificationId'], code: 'invalid_format' }] });
    expect(await domainErrorOf(core.markTaskNotificationsRead(fx.ctx, archived.id, key(), NOW))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.markTaskNotificationsRead(fx.ctx, 'TASK-999999', key(), NOW))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.markTaskNotificationsRead(fx.ctx, 'neither-id-nor-ref', key(), NOW))).toEqual({ kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] });
    expect(await domainErrorOf(core.markAllNotificationsRead(agent, key(), NOW))).toEqual({ kind: 'forbidden' });
  });
});
