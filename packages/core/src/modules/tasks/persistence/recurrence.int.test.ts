import type { ExecutionContextInput, Recurrence, TaskOutput } from '@physalis/contracts';
import { activity, actors, attachments, checklistItems, checklists, comments, favorites, fieldValues, items, itemTags, links, reminders, tasks, users } from '@physalis/db';
import {
  addStatus,
  archiveTask,
  createChecklist,
  createCoreFixture,
  createFavorite,
  createLink,
  createList,
  createTag,
  createTaskViaCore,
  deleteTask,
  endSession,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  insertCommentRow,
  insertFileRow,
  insertReminderRow,
  createAttachment,
  openTestDb,
  sessionUsage,
  setFieldValue,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { zonedInstant } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { spawnOccurrence } from './recurrence-spawn.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Recurrence workspace');
});

const NOW = new Date('2026-11-17T15:00:00.000Z');
const TODAY = '2026-11-17';

const key = () => randomUUID();
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

function task(title = 'Recurring task', overrides: Record<string, unknown> = {}, ctx: CoreFixture = fx): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: ctx.workspaceId, actorId: ctx.actorId, listId: ctx.listId, title, ...overrides });
}

const setRule = (taskId: string, recurrence: Recurrence | null, idempotencyKey: string = key(), ctx: ExecutionContextInput = fx.ctx, now = NOW) =>
  core.setTaskRecurrence(ctx, taskId, { recurrence }, idempotencyKey, now);

async function close(taskId: string, options: { now?: Date; idempotencyKey?: string; statusId?: string; ctx?: ExecutionContextInput } = {}) {
  const current = await core.getTask(fx.ctx, taskId);
  return core.updateTask(
    options.ctx ?? fx.ctx,
    { taskId, expectedRevision: current.revision, changes: { statusId: options.statusId ?? fx.statusIds.closed } },
    options.idempotencyKey ?? key(),
    options.now ?? NOW,
  );
}

async function reopen(taskId: string) {
  const current = await core.getTask(fx.ctx, taskId);
  return core.updateTask(fx.ctx, { taskId, expectedRevision: current.revision, changes: { statusId: fx.statusIds.active } }, key(), NOW);
}

async function stored(taskId: string) {
  const [row] = await testDb.db
    .select({ recurrence: tasks.recurrence, spawnedTaskId: tasks.recurrenceSpawnedTaskId })
    .from(tasks)
    .where(eq(tasks.itemId, taskId));
  return row;
}

async function taskCount(workspaceId = fx.workspaceId): Promise<number> {
  const [row] = await testDb.db.select({ total: count() }).from(items).where(and(eq(items.workspaceId, workspaceId), eq(items.type, 'task')));
  return row?.total ?? 0;
}

async function activityRows(itemId: string) {
  return testDb.db
    .select({ operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId, actorId: activity.actorId })
    .from(activity)
    .where(eq(activity.itemId, itemId))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

async function setOwnerTimeZone(timeZone: string, ctx: CoreFixture = fx) {
  const [actor] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, ctx.actorId));
  await testDb.db.update(users).set({ timezone: timeZone }).where(eq(users.id, String(actor?.userId)));
}

async function spawnedOf(taskId: string): Promise<TaskOutput> {
  const row = await stored(taskId);
  return core.getTask(fx.ctx, String(row?.spawnedTaskId));
}

describe('[core:recurrence-set] writing, switching, reading and stopping', () => {
  it('[core:recurrence-set] writes the normalized rule, reads it by id and by ref, writes an activity and does not bump the revision', async () => {
    const target = await task();
    const recurrence: Recurrence = { rule: { kind: 'weekly', weekdays: [5, 1, 1] }, from: 'closed' };

    const { response, replayed } = await setRule(target.id, recurrence, 'rule-1');

    const normalized = { rule: { kind: 'weekly', weekdays: [1, 5] }, from: 'closed' };
    expect(replayed).toBe(false);
    expect(response).toEqual({ taskId: target.id, recurrence: normalized });
    expect(await core.getTaskRecurrence(fx.ctx, target.id)).toEqual({ taskId: target.id, recurrence: normalized });
    expect(await core.getTaskRecurrence(fx.ctx, target.ref)).toEqual({ taskId: target.id, recurrence: normalized });
    expect((await stored(target.id))?.recurrence).toEqual({ ...normalized, anchorDay: null });
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(target.revision);
    expect((await activityRows(target.id)).filter((row) => row.operation === 'set_recurrence')).toEqual([
      { operation: 'set_recurrence', before: null, after: normalized, revision: null, sessionId: null, actorId: fx.actorId },
    ]);
  });

  it('[core:recurrence-set] the monthly rule that counts from the due date keeps the anchor; writing it again redoes it, with no activity', async () => {
    const withDue = await task('With due date', { dueDate: '2026-01-31' });
    const withoutDue = await task('No due date');
    const monthly: Recurrence = { rule: { kind: 'monthly' }, from: 'due' };

    await setRule(withDue.id, monthly);
    await setRule(withoutDue.id, monthly);
    expect((await stored(withDue.id))?.recurrence).toEqual({ ...monthly, anchorDay: 31 });
    expect((await stored(withoutDue.id))?.recurrence).toEqual({ ...monthly, anchorDay: 17 });

    await core.updateTask(fx.ctx, { taskId: withDue.id, expectedRevision: withDue.revision, changes: { dueDate: '2026-02-10' } }, key(), NOW);
    expect((await stored(withDue.id))?.recurrence).toEqual({ ...monthly, anchorDay: 31 });
    await setRule(withDue.id, monthly);
    expect((await stored(withDue.id))?.recurrence).toEqual({ ...monthly, anchorDay: 10 });
    expect((await activityRows(withDue.id)).filter((row) => row.operation === 'set_recurrence')).toHaveLength(1);
  });

  it('[core:recurrence-set] switching and stopping write an activity; the same rule and null over null write nothing', async () => {
    const target = await task();
    const every3: Recurrence = { rule: { kind: 'every_n_days', interval: 3 }, from: 'due' };

    await setRule(target.id, daily);
    await setRule(target.id, daily);
    await setRule(target.id, every3);
    await setRule(target.id, null);
    await setRule(target.id, null);

    expect(await core.getTaskRecurrence(fx.ctx, target.id)).toEqual({ taskId: target.id, recurrence: null });
    expect((await stored(target.id))?.recurrence).toBeNull();
    expect((await activityRows(target.id)).filter((row) => row.operation === 'set_recurrence').map((row) => [row.before, row.after])).toEqual([
      [null, daily],
      [daily, every3],
      [every3, null],
    ]);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(target.revision);
  });

  it('[core:recurrence-set] the same key returns the stored one; another request with the same key is conflict idempotency', async () => {
    const target = await task();
    const first = await setRule(target.id, daily, 'rule-repeated');

    const again = await setRule(target.id, daily, 'rule-repeated');
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(setRule(target.id, null, 'rule-repeated'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await activityRows(target.id)).filter((row) => row.operation === 'set_recurrence')).toHaveLength(1);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === 'set_task_recurrence')).toHaveLength(1);
  });
});

describe('[core:recurrence-refusals] tasks that do not accept it, and the agent', () => {
  it('[core:recurrence-refusals] archived is task_archived; deleted and from another workspace are not_found, on write and on read', async () => {
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const other = await createCoreFixture(testDb.db, 'Another workspace for recurrence');
    const foreign = await task('From outside', {}, other);
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect(await domainErrorOf(setRule(archived.id, daily))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await domainErrorOf(core.getTaskRecurrence(fx.ctx, archived.id))).toEqual({ kind: 'not_found', resource: 'task' });
    for (const id of [deleted.id, foreign.id]) {
      expect(await domainErrorOf(setRule(id, daily))).toEqual({ kind: 'not_found', resource: 'task' });
      expect(await domainErrorOf(core.getTaskRecurrence(fx.ctx, id))).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect((await stored(foreign.id))?.recurrence).toBeNull();
  });

  it('[core:recurrence-refusals] the agent does not write the rule (forbidden, no key, no quota), but it reads', async () => {
    const target = await task();
    await setRule(target.id, daily);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    const before = await sessionUsage(testDb.db, grant.sessionId);

    expect(await domainErrorOf(setRule(target.id, null, 'agent-rule', grant.ctx))).toEqual({ kind: 'forbidden' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'agent-rule')).toEqual([]);
    expect(await core.getTaskRecurrence(grant.ctx, target.ref)).toEqual({ taskId: target.id, recurrence: daily });
  });
});

describe('[core:recurrence-one-occurrence] closing through update_task', () => {
  it('[core:recurrence-one-occurrence] creates one occurrence with each field of the rule, marks the origin without bumping the revision and writes both activities', async () => {
    const origin = await task('Pay the rent', {
      descriptionMd: 'Through the **database**',
      priority: 'high',
      taskType: 'bug',
      assigneeActorId: fx.actorId,
      estimateMinutes: 30,
      startDate: '2026-11-15',
      dueDate: '2026-11-20',
      statusId: fx.statusIds.active,
    });
    const sibling = await task('Sibling created after');
    await setRule(origin.id, daily);
    const countBefore = await taskCount();

    const { response } = await close(origin.id, { idempotencyKey: 'close-1' });

    expect(response.spawnedRef).not.toBeNull();
    expect(await taskCount()).toBe(countBefore + 1);
    const spawned = await spawnedOf(origin.id);
    expect(spawned).toMatchObject({
      ref: response.spawnedRef,
      revision: 1,
      title: 'Pay the rent',
      descriptionMd: 'Through the **database**',
      listId: fx.listId,
      parentTaskId: null,
      statusId: fx.statusIds.notStarted,
      taskType: 'bug',
      priority: 'high',
      startDate: '2026-11-16',
      dueDate: '2026-11-21',
      assigneeActorId: fx.actorId,
      estimateMinutes: 30,
      authorActorId: fx.actorId,
      archivedAt: null,
    });
    expect(spawned.position > (await core.getTask(fx.ctx, sibling.id)).position).toBe(true);
    expect(await stored(spawned.id)).toEqual({ recurrence: { ...daily, anchorDay: null }, spawnedTaskId: null });
    expect((await stored(origin.id))?.spawnedTaskId).toBe(spawned.id);
    expect((await taskState(testDb.db, fx.workspaceId, origin.id)).revision).toBe(response.revision);

    const originActivity = await activityRows(origin.id);
    expect(originActivity.at(-1)).toEqual({
      operation: 'spawn_occurrence',
      before: null,
      after: { taskId: spawned.id, ref: spawned.ref, dueDate: '2026-11-21' },
      revision: null,
      sessionId: null,
      actorId: fx.actorId,
    });
    const created = await activityRows(spawned.id);
    expect(created.map((row) => [row.operation, row.revision, row.sessionId])).toEqual([['create_task', 1, null]]);
    expect(created[0]?.after).toMatchObject({ id: spawned.id, ref: spawned.ref, dueDate: '2026-11-21' });
  });

  it('[core:recurrence-one-occurrence] the recurring subtask generates the occurrence under the same parent, at the end of its siblings', async () => {
    const parent = await task('Parent');
    const first = await task('First child', { parentTaskId: parent.id });
    const child = await task('Recurring child', { parentTaskId: parent.id, dueDate: '2026-11-17' });
    await setRule(child.id, { rule: { kind: 'monthly' }, from: 'due' });

    const { response } = await close(child.id);

    const spawned = await spawnedOf(child.id);
    expect(spawned).toMatchObject({ ref: response.spawnedRef, parentTaskId: parent.id, dueDate: '2026-12-17', startDate: null });
    expect(spawned.position > (await core.getTask(fx.ctx, first.id)).position).toBe(true);
  });

  it('[core:recurrence-one-occurrence] without a rule, or with a rule and a change that does not close, nothing is born', async () => {
    const plain = await task('No rule');
    const recurring = await task('With a rule');
    await setRule(recurring.id, daily);
    const countBefore = await taskCount();

    expect((await close(plain.id)).response.spawnedRef).toBeNull();
    const renamed = await core.updateTask(fx.ctx, { taskId: recurring.id, expectedRevision: recurring.revision, changes: { title: 'Renamed one' } }, key(), NOW);
    expect(renamed.response.spawnedRef).toBeNull();
    expect((await close(recurring.id, { statusId: fx.statusIds.active })).response.spawnedRef).toBeNull();

    expect(await taskCount()).toBe(countBefore);
    expect((await stored(recurring.id))?.spawnedTaskId).toBeNull();
  });
});

describe('[core:recurrence-reorder-close] closing through reorder_task', () => {
  const reorder = (taskId: string, revision: number, statusId?: string, idempotencyKey: string = key()) =>
    core.reorderTask(fx.ctx, { taskId, expectedRevision: revision, ...(statusId === undefined ? {} : { statusId }), beforeTaskId: null, afterTaskId: null }, idempotencyKey, NOW);

  it('[core:recurrence-reorder-close] dragging to the closed column generates and returns spawnedRef', async () => {
    const origin = await task('On the board', { dueDate: '2026-11-18' });
    await setRule(origin.id, daily);

    const { response } = await reorder(origin.id, origin.revision, fx.statusIds.closed, 'drag-1');

    expect(response.statusId).toBe(fx.statusIds.closed);
    const spawned = await spawnedOf(origin.id);
    expect(response.spawnedRef).toBe(spawned.ref);
    expect(spawned).toMatchObject({ dueDate: '2026-11-19', statusId: fx.statusIds.notStarted });
    expect((await taskState(testDb.db, fx.workspaceId, origin.id)).revision).toBe(response.revision);
    expect((await reorder(origin.id, origin.revision, fx.statusIds.closed, 'drag-1')).response.spawnedRef).toBe(spawned.ref);
  });

  it('[core:recurrence-reorder-close] between closed columns, reopening, dropping in the same place and reordering without a status generate nothing', async () => {
    const otherClosed = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'z', name: 'File' });
    const done = await task('Already closed', { statusId: fx.statusIds.closed });
    const open = await task('Open one', { statusId: fx.statusIds.active });
    await setRule(done.id, daily);
    await setRule(open.id, daily);
    const countBefore = await taskCount();

    const samePlace = await reorder(open.id, open.revision, fx.statusIds.active);
    expect(samePlace.response).toMatchObject({ revision: open.revision, spawnedRef: null });
    expect((await reorder(open.id, open.revision)).response.spawnedRef).toBeNull();
    const between = await reorder(done.id, done.revision, otherClosed.id);
    expect(between.response.spawnedRef).toBeNull();
    const reopened = await reorder(done.id, between.response.revision, fx.statusIds.active);
    expect(reopened.response.spawnedRef).toBeNull();

    expect(await taskCount()).toBe(countBefore);
  });
});

describe('[core:recurrence-inheritance] what the occurrence inherits', () => {
  it('[core:recurrence-inheritance] tags, values of the active fields, unchecked checklists and before_due reminders with the new fire_at; nothing else', async () => {
    const origin = await task('With content', { dueDate: '2026-11-20' });
    const tagA = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Home' });
    const tagB = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Accounts' });
    await core.setTaskTags(fx.ctx, origin.id, { tagIds: [tagB.id, tagA.id] }, key());
    const active = (await core.createField(fx.ctx, { name: 'Account', type: 'text', options: [], listIds: [fx.listId] }, key())).response;
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const inactive = (await core.createField(fx.ctx, { name: 'Hidden', type: 'number', options: [], listIds: [otherList] }, key())).response;
    await core.setTaskFields(fx.ctx, origin.id, { changes: [{ fieldId: active.id, value: 'Light' }] }, key());
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, fieldId: inactive.id, fieldType: 'number', valueNumber: '7' });
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, title: 'Before', items: [{ text: 'Separate', done: true, position: 'a0' }, { text: 'Pay', position: 'a1' }] });
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, title: 'After', items: [{ text: 'Archive', done: true, position: 'b0' }] });
    await createChecklist(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, title: 'Empty', items: [] });
    const kept = (await core.createReminder(fx.ctx, origin.id, { kind: 'before_due', daysBefore: 1, time: '09:00' }, key(), NOW)).response;
    await insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, authorActorId: fx.actorId, daysBefore: 4, timeOfDay: '09:00' });
    const removed = (await core.createReminder(fx.ctx, origin.id, { kind: 'before_due', daysBefore: 2, time: '10:00' }, key(), NOW)).response;
    await core.deleteReminder(fx.ctx, removed.id, key(), NOW);
    await core.createReminder(fx.ctx, origin.id, { kind: 'at', at: '2026-12-01T12:00:00.000Z' }, key(), NOW);
    await task('Subtask', { parentTaskId: origin.id });
    await insertCommentRow(testDb.db, { workspaceId: fx.workspaceId, itemId: origin.id, authorActorId: fx.actorId });
    const file = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: origin.id, fileItemId: file.item.id, authorActorId: fx.actorId });
    const neighbor = await task('Neighbor');
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: origin.id, toItemId: neighbor.id, authorActorId: fx.actorId });
    await createFavorite(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, itemId: origin.id });
    await setRule(origin.id, daily);
    expect(kept.state).toBe('scheduled');

    await close(origin.id);

    const spawned = await spawnedOf(origin.id);
    expect((await core.listTaskTags(fx.ctx, spawned.id)).items.map((tag) => tag.name)).toEqual(['Accounts', 'Home']);
    expect(await testDb.db.select({ fieldId: fieldValues.fieldId, valueText: fieldValues.valueText }).from(fieldValues).where(eq(fieldValues.itemId, spawned.id))).toEqual([
      { fieldId: active.id, valueText: 'Light' },
    ]);
    const lists = (await core.listChecklists(fx.ctx, spawned.ref)).items;
    expect(lists.map((list) => [list.title, list.items.map((entry) => [entry.text, entry.done])])).toEqual([
      ['Before', [['Separate', false], ['Pay', false]]],
      ['After', [['Archive', false]]],
      ['Empty', []],
    ]);
    const positions = await testDb.db
      .select({ position: checklistItems.position })
      .from(checklistItems)
      .innerJoin(checklists, eq(checklists.id, checklistItems.checklistId))
      .where(eq(checklists.itemId, spawned.id))
      .orderBy(asc(checklistItems.position));
    expect(positions.map((row) => row.position)).toEqual(['a0', 'a1', 'b0']);
    const copies = await testDb.db.select().from(reminders).where(eq(reminders.itemId, spawned.id));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({
      authorActorId: fx.actorId,
      triggerKind: 'before_due',
      daysBefore: 1,
      state: 'scheduled',
      attempts: 0,
      errorCode: null,
      sentAt: null,
      deletedAt: null,
      fireAt: zonedInstant('2026-11-20', '09:00', 'America/Sao_Paulo'),
    });
    const none = async (rows: Promise<unknown[]>) => {
      expect(await rows).toEqual([]);
    };
    await none(testDb.db.select().from(tasks).where(and(eq(tasks.parentTaskId, spawned.id))));
    await none(testDb.db.select().from(comments).where(eq(comments.itemId, spawned.id)));
    await none(testDb.db.select().from(attachments).where(eq(attachments.ownerItemId, spawned.id)));
    await none(testDb.db.select().from(links).where(eq(links.fromItemId, spawned.id)));
    await none(testDb.db.select().from(favorites).where(eq(favorites.itemId, spawned.id)));
    expect((await activityRows(spawned.id)).map((row) => row.operation)).toEqual(['create_task']);
    expect(await testDb.db.select().from(itemTags).where(eq(itemTags.itemId, origin.id))).toHaveLength(2);
  });
});

describe('[core:recurrence-overdue] dates that fell behind', () => {
  it('[core:recurrence-overdue] from due, a due date overdue for weeks goes to the first date from today; without a due date it starts from today', async () => {
    const late = await task('Late', { dueDate: '2026-10-27' });
    const weekly = await task('Weekly overdue', { dueDate: '2026-10-26' });
    const noDue = await task('No due date');
    await setRule(late.id, daily);
    await setRule(weekly.id, { rule: { kind: 'weekly', weekdays: [1] }, from: 'due' });
    await setRule(noDue.id, daily);

    await close(late.id);
    await close(weekly.id);
    await close(noDue.id);

    expect((await spawnedOf(late.id)).dueDate).toBe(TODAY);
    expect((await spawnedOf(weekly.id)).dueDate).toBe('2026-11-23');
    expect((await spawnedOf(noDue.id)).dueDate).toBe('2026-11-18');
  });

  it('[core:recurrence-overdue] from closed counts from the day of closing in the time zone of the owner, not from the due date', async () => {
    const future = await task('Due far away', { dueDate: '2027-03-01', startDate: '2027-02-27' });
    await setRule(future.id, { rule: { kind: 'every_n_days', interval: 2 }, from: 'closed' });

    await close(future.id);

    expect(await spawnedOf(future.id)).toMatchObject({ dueDate: '2026-11-19', startDate: '2026-11-17' });
  });
});

describe('[core:recurrence-dst] the local day and the reminders at the time changes', () => {
  it('[core:recurrence-dst] 23:30 local on the night of the change in New York and near midnight in UTC-3 use the local day', async () => {
    const nightOfChange = await task('Night of the turn');
    await setRule(nightOfChange.id, { rule: { kind: 'daily' }, from: 'closed' });
    await setOwnerTimeZone('America/New_York');
    await close(nightOfChange.id, { now: new Date('2026-03-09T03:30:00Z') });
    expect((await spawnedOf(nightOfChange.id)).dueDate).toBe('2026-03-09');

    await setOwnerTimeZone('America/Sao_Paulo');
    const nearMidnight = await task('Near midnight');
    await setRule(nearMidnight.id, { rule: { kind: 'daily' }, from: 'closed' });
    await close(nearMidnight.id, { now: new Date('2026-11-18T02:45:00Z') });
    expect((await spawnedOf(nearMidnight.id)).dueDate).toBe('2026-11-18');
  });

  it('[core:recurrence-dst] the fire_at of the copied reminder respects the gap and the repeated hour', async () => {
    await setOwnerTimeZone('America/New_York');
    const now = new Date('2026-02-10T12:00:00Z');
    const spring = await task('Primavera', { dueDate: '2026-03-07' });
    const autumn = await task('Autumn', { dueDate: '2026-10-31' });
    await core.createReminder(fx.ctx, spring.id, { kind: 'before_due', daysBefore: 0, time: '02:30' }, key(), now);
    await core.createReminder(fx.ctx, autumn.id, { kind: 'before_due', daysBefore: 0, time: '01:30' }, key(), now);
    await setRule(spring.id, daily, key(), fx.ctx, now);
    await setRule(autumn.id, daily, key(), fx.ctx, now);

    await close(spring.id, { now });
    await close(autumn.id, { now });

    const fireOf = async (taskId: string) => {
      const spawned = await spawnedOf(taskId);
      const [row] = await testDb.db.select({ fireAt: reminders.fireAt }).from(reminders).where(eq(reminders.itemId, spawned.id));
      return [spawned.dueDate, row?.fireAt?.toISOString()];
    };
    expect(await fireOf(spring.id)).toEqual(['2026-03-08', '2026-03-08T07:30:00.000Z']);
    expect(await fireOf(autumn.id)).toEqual(['2026-11-01', '2026-11-01T05:30:00.000Z']);
  });
});

describe('[core:recurrence-idempotent-repeat] one occurrence per task', () => {
  it('[core:recurrence-idempotent-repeat] the same key returns the same ref without a new task; reopening and closing with another key does not duplicate', async () => {
    const origin = await task();
    await setRule(origin.id, daily);
    const first = await close(origin.id, { idempotencyKey: 'close-once' });
    const countAfter = await taskCount();

    const replay = await core.updateTask(
      fx.ctx,
      { taskId: origin.id, expectedRevision: origin.revision, changes: { statusId: fx.statusIds.closed } },
      'close-once',
      NOW,
    );
    expect(replay).toEqual({ response: first.response, replayed: true });
    await reopen(origin.id);
    expect((await close(origin.id)).response.spawnedRef).toBeNull();
    expect(await taskCount()).toBe(countAfter);
    expect((await activityRows(origin.id)).filter((row) => row.operation === 'spawn_occurrence')).toHaveLength(1);
  });

  it('[core:recurrence-idempotent-repeat] spawnOccurrence twice in the same transaction generates one; an archived occurrence is not recreated', async () => {
    const origin = await task('Two calls');
    await setRule(origin.id, daily);
    const ctx = parseContext(fx.ctx);

    const results = await inTransaction(testDb.db, async (tx) => {
      const input = { ctx, task: origin, traceId: null, sessionId: null, now: NOW };
      return [await spawnOccurrence(tx, input), await spawnOccurrence(tx, input)];
    });
    expect(results[0]).toMatchObject({ dueDate: '2026-11-18' });
    expect(results[1]).toBeNull();

    const archivedOrigin = await task('Archived occurrence');
    await setRule(archivedOrigin.id, daily);
    await close(archivedOrigin.id);
    await archiveTask(testDb.db, (await spawnedOf(archivedOrigin.id)).id);
    await reopen(archivedOrigin.id);
    const countBefore = await taskCount();
    expect((await close(archivedOrigin.id)).response.spawnedRef).toBeNull();
    expect(await taskCount()).toBe(countBefore);
  });
});

describe('[core:concurrent-recurrence] writes at the same time', () => {
  const spawnedCount = async (originId: string) => (await activityRows(originId)).filter((row) => row.operation === 'spawn_occurrence').length;

  it('[core:concurrent-recurrence] two tabs and update_task with reorder_task: at most one occurrence, the other request is a revision conflict', async () => {
    const twoTabs = await task('Two of tabs');
    const mixed = await task('Update and reorder');
    await setRule(twoTabs.id, daily);
    await setRule(mixed.id, daily);
    const closeIt = (taskId: string, revision: number) =>
      core.updateTask(fx.ctx, { taskId, expectedRevision: revision, changes: { statusId: fx.statusIds.closed } }, key(), NOW);

    const tabs = await Promise.allSettled([closeIt(twoTabs.id, twoTabs.revision), closeIt(twoTabs.id, twoTabs.revision)]);
    const both = await Promise.allSettled([
      closeIt(mixed.id, mixed.revision),
      core.reorderTask(fx.ctx, { taskId: mixed.id, expectedRevision: mixed.revision, statusId: fx.statusIds.closed, beforeTaskId: null, afterTaskId: null }, key(), NOW),
    ]);

    for (const outcome of [tabs, both]) {
      expect(outcome.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = outcome.find((result) => result.status === 'rejected');
      expect(rejected?.status === 'rejected' && rejected.reason instanceof DomainFailure ? rejected.reason.error : rejected).toEqual({ kind: 'conflict', reason: 'revision' });
    }
    expect(await spawnedCount(twoTabs.id)).toBe(1);
    expect(await spawnedCount(mixed.id)).toBe(1);
  });

  it('[core:concurrent-recurrence] the rule written at the same time as the closing ends either with or without an occurrence, never halfway', async () => {
    const racing = await task('Race');
    const [ruled, closed] = await Promise.all([setRule(racing.id, daily), close(racing.id)]);
    expect(ruled.response.recurrence).toEqual(daily);
    const marker = (await stored(racing.id))?.spawnedTaskId ?? null;
    expect(closed.response.spawnedRef === null).toBe(marker === null);
    expect(await spawnedCount(racing.id)).toBe(marker === null ? 0 : 1);
  });

  it('[core:concurrent-recurrence] the rule that appears between the read without a lock and the lock of the task counts as no rule, without deadlock', async () => {
    const target = await task('Rule in the middle');
    const held = await holdLock(testDb.db, (tx) =>
      tx.update(tasks).set({ recurrence: { ...daily, anchorDay: null } }).where(eq(tasks.itemId, target.id)),
    );
    const closing = close(target.id);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the close waits for the task lock' });
    await held.release();

    const { response } = await closing;
    expect(response.spawnedRef).toBeNull();
    expect(await stored(target.id)).toEqual({ recurrence: { ...daily, anchorDay: null }, spawnedTaskId: null });
  });
});

describe('[core:recurrence-agent] the agent that closes', () => {
  it('[core:recurrence-agent] the occurrence is born without charging quota; the undo reopens the origin, keeps the born one and shows it as preserve', async () => {
    const origin = await task('Closed one by the agent', { statusId: fx.statusIds.active, dueDate: '2026-11-20' });
    await setRule(origin.id, daily);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });

    const { response } = await close(origin.id, { ctx: grant.ctx });

    const spawned = await spawnedOf(origin.id);
    expect(response.spawnedRef).toBe(spawned.ref);
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    expect(usage.used).toMatchObject({ update_task: 1, create_task: 0 });
    expect((await activityRows(origin.id)).at(-1)).toMatchObject({ operation: 'spawn_occurrence', sessionId: grant.sessionId, actorId: fx.agentActorId });
    expect(await activityRows(spawned.id)).toEqual([expect.objectContaining({ operation: 'create_task', sessionId: null, actorId: fx.agentActorId })]);

    await endSession(core, fx.ctx, grant.sessionId, NOW);
    const occurrenceItem = { itemId: spawned.id, ref: spawned.ref, title: spawned.title, effect: 'preserve', reason: 'occurrence_by_recurrence', detail: null };
    const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(preview.items).toEqual([
      expect.objectContaining({ itemId: origin.id, effect: 'restore', reason: 'changed_by_session' }),
      occurrenceItem,
    ]);
    const countBefore = await taskCount();

    const undone = await core.undoAgentSession(fx.ctx, grant.sessionId, key(), NOW);

    expect(undone.response.items).toEqual([expect.objectContaining({ itemId: origin.id, effect: 'restore' }), occurrenceItem]);
    expect((await core.getTask(fx.ctx, origin.id)).statusId).toBe(fx.statusIds.active);
    expect(await core.getTask(fx.ctx, spawned.id)).toMatchObject({ archivedAt: null, statusId: fx.statusIds.notStarted });
    expect(await taskCount()).toBe(countBefore);
    expect((await stored(origin.id))?.spawnedTaskId).toBe(spawned.id);
    const after = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(after).toMatchObject({ items: [occurrenceItem], alreadyUndone: 1 });
  });
});

describe('[core:recurrence-other-workspace] nothing crosses workspaces', () => {
  it('[core:recurrence-other-workspace] the other workspace does not read, write or close; the occurrence stays in the origin workspace, in the time zone of its owner', async () => {
    const other = await createCoreFixture(testDb.db, 'Neighboring recurrence workspace');
    await setOwnerTimeZone('Asia/Tokyo', other);
    const origin = await task('From the source');
    await setRule(origin.id, { rule: { kind: 'daily' }, from: 'closed' });
    const foreignCount = await taskCount(other.workspaceId);

    expect(await domainErrorOf(setRule(origin.id, null, key(), other.ctx))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.getTaskRecurrence(other.ctx, origin.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(close(origin.id, { ctx: other.ctx }))).toEqual({ kind: 'not_found', resource: 'task' });
    await close(origin.id, { now: new Date('2026-11-18T02:00:00Z') });

    const spawned = await spawnedOf(origin.id);
    expect(spawned).toMatchObject({ workspaceId: fx.workspaceId, listId: fx.listId, dueDate: '2026-11-18' });
    expect(await taskCount(other.workspaceId)).toBe(foreignCount);
    const [row] = await testDb.db.select({ workspaceId: items.workspaceId }).from(items).where(and(eq(items.id, spawned.id), isNull(items.deletedAt)));
    expect(row?.workspaceId).toBe(fx.workspaceId);
  });
});
