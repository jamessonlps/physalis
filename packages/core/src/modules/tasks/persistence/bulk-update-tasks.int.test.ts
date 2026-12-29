import type { BulkChanges, CreateFieldInput, FieldDef, Recurrence, TaskOutput } from '@physalis/contracts';
import { activity, fieldValues, itemTags, reminders, tasks } from '@physalis/db';
import {
  activityOf,
  addStatus,
  archiveTask,
  createCoreFixture,
  createList,
  createTag,
  createTaskViaCore,
  grantAgentSession,
  idempotencyEntries,
  insertReminderRow,
  openTestDb,
  sessionUsage,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizeBulkUpdateInput } from '../domain/bulk-update.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { zonedInstant } from '../../../shared/domain/index.ts';
import { applyBulkUpdate } from './bulk-update-tasks.ts';
import { createCore } from '../../../create-core.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the batch');
});

const NOW = new Date('2026-11-17T15:00:00.000Z');
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const key = () => randomUUID();
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

function task(title = 'Task of the batch', overrides: Record<string, unknown> = {}, owner: CoreFixture = fx): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: owner.workspaceId, actorId: owner.actorId, listId: owner.listId, title, ...overrides });
}

const pick = (...list: { id: string; revision: number }[]) => list.map((item) => ({ taskId: item.id, expectedRevision: item.revision }));

const bulk = (list: { taskId: string; expectedRevision: number }[], changes: BulkChanges, idempotencyKey: string = key(), ctx = fx.ctx) =>
  core.bulkUpdateTasks(ctx, { tasks: list, changes }, idempotencyKey, NOW);

async function field(name: string, type: CreateFieldInput['type'], options: string[] = [], listIds: string[] = [fx.listId]): Promise<FieldDef> {
  const input = { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds };
  return (await core.createField(fx.ctx, input, key())).response;
}

async function bump(target: TaskOutput): Promise<TaskOutput> {
  await core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: target.revision, changes: { estimateMinutes: 30 } }, key(), NOW);
  return core.getTask(fx.ctx, target.id);
}

const tagsOf = async (taskId: string) => (await core.listTaskTags(fx.ctx, taskId)).items.map((tag) => tag.id);
const fieldsOf = async (taskId: string) => (await core.listTaskFields(fx.ctx, taskId)).fields;
const operations = async (taskId: string) => (await activityOf(testDb.db, fx.workspaceId, taskId)).map((row) => row.operation);

describe('[core:batch-partial] partial success', () => {
  it('[core:batch-partial] the good changes go with revision + 1 and one activity; a stale revision, an archived task, a nonexistent one and a start after the due date stay out, without writing', async () => {
    const good = [await task('Good without due date'), await task('Good with due date', { dueDate: '2026-11-20' })];
    const stale = await task('Old revision');
    await bump(stale);
    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    const late = await task('Due before', { dueDate: '2026-11-10' });
    const missing = randomUUID();
    const untouched = await Promise.all([stale, archived, late].map((item) => taskState(testDb.db, fx.workspaceId, item.id)));

    const { response, replayed } = await bulk(
      [...pick(...good, stale, archived, late), { taskId: missing, expectedRevision: 1 }],
      { priority: 'high', startDate: '2026-11-15' },
    );

    expect(replayed).toBe(false);
    expect(response.changed).toEqual(
      [...good].sort((a, b) => byId(a.id, b.id)).map((item) => ({ id: item.id, ref: item.ref, revision: 2, spawnedRef: null })),
    );
    expect(response.skipped).toEqual(
      [
        { id: stale.id, ref: stale.ref, reason: 'conflict' },
        { id: archived.id, ref: archived.ref, reason: 'archived' },
        { id: late.id, ref: late.ref, reason: 'start_after_due' },
        { id: missing, ref: null, reason: 'not_found' },
      ].sort((a, b) => byId(a.id, b.id)),
    );
    expect(response.unchanged).toEqual([]);
    for (const item of good) {
      expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ revision: 2, priority: 'high', startDate: '2026-11-15' });
      const bulkRows = (await activityOf(testDb.db, fx.workspaceId, item.id)).filter((row) => row.operation === 'bulk_update_tasks');
      expect(bulkRows).toEqual([
        expect.objectContaining({ revision: 2, actorId: fx.actorId, before: { priority: null, startDate: null }, after: { priority: 'high', startDate: '2026-11-15' } }),
      ]);
    }
    expect(await Promise.all([stale, archived, late].map((item) => taskState(testDb.db, fx.workspaceId, item.id)))).toEqual(untouched);
    for (const item of [archived, late]) expect(await operations(item.id)).toEqual(['create_task']);

    const entry = (await core.listTaskActivity(fx.ctx, good[0]?.id ?? '', {})).items.at(-1);
    expect(entry).toMatchObject({
      operation: 'bulk_update_tasks',
      revision: 2,
      session: null,
      changes: [
        { field: 'priority', from: null, to: 'high' },
        { field: 'startDate', from: null, to: '2026-11-15' },
      ],
    });
  });
});

describe('[core:batch-no-effect] values equal to the current ones', () => {
  it('[core:batch-no-effect] the task that already has the values goes to unchanged, with no new revision or activity; the other one changes', async () => {
    const already = await task('Already high', { priority: 'high' });
    const other = await task('Still without priority');
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    await core.setTaskTags(fx.ctx, already.id, { tagIds: [tag.id] }, key());
    await core.setTaskTags(fx.ctx, other.id, { tagIds: [tag.id] }, key());
    const before = await activityOf(testDb.db, fx.workspaceId, already.id);

    const { response } = await bulk(pick(already, other), { priority: 'high', addTagIds: [tag.id] });

    expect(response).toEqual({ changed: [{ id: other.id, ref: other.ref, revision: 2, spawnedRef: null }], skipped: [], unchanged: [already.id] });
    expect((await taskState(testDb.db, fx.workspaceId, already.id)).revision).toBe(1);
    expect(await activityOf(testDb.db, fx.workspaceId, already.id)).toEqual(before);
    expect(await operations(other.id)).toEqual(['create_task', 'add_tag', 'bulk_update_tasks']);
  });
});

describe('[core:batch-tags-and-fields] tags and field values', () => {
  it('[core:batch-tags-and-fields] adds and removes tags in order, writes and clears fields, and the revision goes up also when only a tag or a field changes', async () => {
    const [a, b, c] = [await createTag(testDb.db, { workspaceId: fx.workspaceId }), await createTag(testDb.db, { workspaceId: fx.workspaceId }), await createTag(testDb.db, { workspaceId: fx.workspaceId })];
    const client = await field('Client', 'text');
    const phase = await field('Phase', 'dropdown', ['Idea', 'Done']);
    const optionId = phase.options[1]?.id ?? '';
    const first = await task('With tag');
    const second = await task('No tag');
    await core.setTaskTags(fx.ctx, first.id, { tagIds: [a.id, c.id] }, key());

    const { response } = await bulk(pick(first, second), {
      addTagIds: [b.id],
      removeTagIds: [a.id],
      fields: [
        { fieldId: client.id, value: 'ACME' },
        { fieldId: phase.id, value: optionId },
      ],
    });

    expect(response.changed.map((item) => item.revision)).toEqual([2, 2]);
    expect(await tagsOf(first.id)).toEqual([c.id, b.id]);
    expect(await tagsOf(second.id)).toEqual([b.id]);
    for (const item of [first, second]) expect(await fieldsOf(item.id)).toEqual({ [client.id]: 'ACME', [phase.id]: optionId });
    const rows = await activityOf(testDb.db, fx.workspaceId, first.id);
    expect(rows.filter((row) => ['add_tag', 'remove_tag', 'set_field_value'].includes(row.operation)).map((row) => [row.operation, row.revision])).toEqual([
      ['add_tag', null],
      ['add_tag', null],
      ['remove_tag', null],
      ['add_tag', null],
      ['set_field_value', null],
      ['set_field_value', null],
    ]);
    expect(rows.at(-1)).toMatchObject({
      operation: 'bulk_update_tasks',
      revision: 2,
      before: { tagIds: [a.id, c.id], fields: { [client.id]: null, [phase.id]: null } },
      after: { tagIds: [c.id, b.id], fields: { [client.id]: 'ACME', [phase.id]: optionId } },
    });
    const entry = (await core.listTaskActivity(fx.ctx, first.id, {})).items.at(-1);
    expect(entry).toMatchObject({ operation: 'bulk_update_tasks', changes: [] });

    const onlyTag = await bulk([{ taskId: first.id, expectedRevision: 2 }], { addTagIds: [a.id] });
    expect(onlyTag.response.changed).toEqual([{ id: first.id, ref: first.ref, revision: 3, spawnedRef: null }]);
    const cleared = await bulk([{ taskId: first.id, expectedRevision: 3 }], { fields: [{ fieldId: client.id, value: null }] });
    expect(cleared.response.changed.map((item) => item.revision)).toEqual([4]);
    expect(await fieldsOf(first.id)).toEqual({ [phase.id]: optionId });
    expect(await tagsOf(first.id)).toEqual([c.id, b.id, a.id]);
  });

  it('[core:batch-tags-and-fields] a nonexistent tag, an inactive field, a value of the wrong type, a status from another list and a foreign assignee refuse the whole request without writing, even with tasks that would be refused', async () => {
    const other = await createCoreFixture(testDb.db, 'Foreign workspace of the batch');
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inactive = await field('Only in another list', 'text', [], [otherList.list.id]);
    const points = await field('Points', 'number');
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const fresh = await task('Valid');
    const stale = await task('Old revision');
    await bump(stale);
    const list = pick(fresh, stale);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const cases: [BulkChanges, unknown][] = [
      [{ addTagIds: [tag.id, randomUUID()] }, { kind: 'validation', issues: [{ path: ['changes', 'addTagIds', 1], code: 'unknown_tag' }] }],
      [{ removeTagIds: [randomUUID()] }, { kind: 'validation', issues: [{ path: ['changes', 'removeTagIds', 0], code: 'unknown_tag' }] }],
      [{ fields: [{ fieldId: inactive.id, value: 'x' }] }, { kind: 'validation', issues: [{ path: ['changes', 'fields', 0, 'fieldId'], code: 'field_not_active' }] }],
      [{ fields: [{ fieldId: randomUUID(), value: 'x' }] }, { kind: 'validation', issues: [{ path: ['changes', 'fields', 0, 'fieldId'], code: 'unknown_field' }] }],
      [{ fields: [{ fieldId: points.id, value: 'many' }] }, { kind: 'validation', issues: [{ path: ['changes', 'fields', 0, 'value'], code: 'invalid_value' }] }],
      [{ statusId: otherList.closed.id }, { kind: 'validation', issues: [{ path: ['changes', 'statusId'], code: 'status_outside_list' }] }],
      [{ assigneeActorId: other.actorId }, { kind: 'not_found', resource: 'actor' }],
      [{}, { kind: 'validation', issues: [{ path: ['changes'], code: 'empty_changes' }] }],
      [{ addTagIds: [tag.id], removeTagIds: [tag.id] }, { kind: 'validation', issues: [{ path: ['changes', 'addTagIds', 0], code: 'tag_in_both' }] }],
    ];
    for (const [changes, expected] of cases) expect(await domainErrorOf(bulk(list, changes))).toEqual(expected);

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await testDb.db.select().from(itemTags).where(eq(itemTags.workspaceId, fx.workspaceId))).toEqual([]);
    expect(await testDb.db.select().from(fieldValues).where(eq(fieldValues.workspaceId, fx.workspaceId))).toEqual([]);
  });
});

describe('[core:batch-all-or-nothing] the batch in strict mode, for the approved plan', () => {
  const strict = (changes: BulkChanges, list: { taskId: string; expectedRevision: number }[], sessionId: string | null) =>
    inTransaction(testDb.db, (tx) =>
      applyBulkUpdate(tx, parseContext(fx.ctx), normalizeBulkUpdateInput({ tasks: list, changes }), { mode: 'strict', traceId: null, sessionId, now: NOW, indexing: null }),
    );

  it('[core:batch-all-or-nothing] the first refusal throws the error for its reason, and the rollback undoes the core, tags, fields and occurrence of the ones already written', async () => {
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const client = await field('Client', 'text');
    const created = [await task('One', { dueDate: '2026-11-20' }), await task('Two', { dueDate: '2026-11-20' }), await task('Three', { dueDate: '2026-11-20' })].sort((x, y) =>
      byId(x.id, y.id),
    );
    const [firstTask, middle, lastTask] = created;
    if (firstTask === undefined || middle === undefined || lastTask === undefined) throw new Error('tasks missing');
    await core.setTaskRecurrence(fx.ctx, firstTask.id, { recurrence: daily }, key(), NOW);
    const stale = await bump(lastTask);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const changes: BulkChanges = { statusId: fx.statusIds.closed, addTagIds: [tag.id], fields: [{ fieldId: client.id, value: 'ACME' }] };

    expect(await domainErrorOf(strict(changes, pick(firstTask, middle, lastTask), null))).toEqual({ kind: 'conflict', reason: 'revision' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    for (const item of [firstTask, middle]) {
      expect(await taskState(testDb.db, fx.workspaceId, item.id)).toMatchObject({ revision: 1, statusId: item.statusId });
      expect(await tagsOf(item.id)).toEqual([]);
      expect(await fieldsOf(item.id)).toEqual({});
    }
    const [marker] = await testDb.db.select({ spawned: tasks.recurrenceSpawnedTaskId }).from(tasks).where(eq(tasks.itemId, firstTask.id));
    expect(marker?.spawned).toBeNull();

    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    const late = await task('Due before', { dueDate: '2026-11-10' });
    expect(await domainErrorOf(strict({ priority: 'urgent' }, [...pick(middle), { taskId: randomUUID(), expectedRevision: 1 }], null))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(strict({ priority: 'urgent' }, pick(middle, archived), null))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(await domainErrorOf(strict({ startDate: '2026-11-15' }, pick(middle, late), null))).toEqual({
      kind: 'validation',
      issues: [{ path: ['changes', 'startDate'], code: 'start_after_due' }],
    });
    expect((await taskState(testDb.db, fx.workspaceId, middle.id)).priority).toBeNull();
    expect(stale.revision).toBe(2);
  });

  it('[core:batch-all-or-nothing] with no refusal, it writes like the partial one, with the session of the caller on every activity (core, tag, field and occurrence)', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    const tag = await createTag(testDb.db, { workspaceId: fx.workspaceId });
    const client = await field('Client', 'text');
    const recurring = await task('Recurring', { dueDate: '2026-11-20' });
    const plain = await task('Simple');
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);

    const response = await strict(
      { statusId: fx.statusIds.closed, addTagIds: [tag.id], fields: [{ fieldId: client.id, value: 'ACME' }] },
      pick(recurring, plain),
      grant.sessionId,
    );

    expect(response.skipped).toEqual([]);
    expect(response.changed.map((item) => item.revision)).toEqual([2, 2]);
    const spawnedRef = response.changed.find((item) => item.id === recurring.id)?.spawnedRef;
    expect(spawnedRef).toMatch(/^TASK-\d+$/);
    const spawned = await core.getTask(fx.ctx, spawnedRef ?? '');
    const written = await testDb.db
      .select({ operation: activity.operation, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.itemId, [recurring.id, plain.id, spawned.id])))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    const bulkWritten = written.filter((row) => !['create_task', 'set_recurrence', 'create_field'].includes(row.operation));
    expect(new Set(bulkWritten.map((row) => row.operation))).toEqual(new Set(['add_tag', 'set_field_value', 'bulk_update_tasks', 'spawn_occurrence']));
    for (const row of bulkWritten) expect(row.sessionId).toBe(grant.sessionId);
  });
});

describe('[core:batch-refusals] refusals of the whole request', () => {
  it('[core:batch-refusals] an agent is forbidden without charging quota or storing the key; tasks from different lists are tasks_in_different_lists, without writing', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
    const target = await task();
    const used = await sessionUsage(testDb.db, grant.sessionId);
    expect(await domainErrorOf(bulk(pick(target), { priority: 'high' }, key(), grant.ctx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.undoBulkUpdateTasks(grant.ctx, { steps: [{ taskId: target.id, revision: 2 }] }, key()))).toEqual({ kind: 'forbidden' });
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(used);

    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const elsewhere = await task('In another list', { listId: otherList.list.id });
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    expect(await domainErrorOf(bulk(pick(target, elsewhere), { priority: 'high' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['tasks'], code: 'tasks_in_different_lists' }],
    });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ operation: 'bulk_update_tasks' })]),
    );
  });

  it('[core:batch-refusals] only nonexistent or other-workspace tasks give a 404, without writing or storing the key; mixed with an existing one, the foreign ones become not_found with a null ref and nothing leaks', async () => {
    const other = await createCoreFixture(testDb.db, 'Neighbor workspace of the batch');
    const foreign = await task('Task of the neighbor', {}, other);
    const mine = await task('Mine');
    const missing = randomUUID();
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const foreignBefore = await taskState(testDb.db, other.workspaceId, foreign.id);

    const reused = key();
    expect(await domainErrorOf(bulk([...pick(foreign), { taskId: missing, expectedRevision: 1 }], { priority: 'high' }, reused))).toEqual({
      kind: 'not_found',
      resource: 'task',
    });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);

    const { response } = await bulk([...pick(foreign, mine), { taskId: missing, expectedRevision: 1 }], { priority: 'high' }, reused);
    expect(response.changed).toEqual([{ id: mine.id, ref: mine.ref, revision: 2, spawnedRef: null }]);
    expect(response.skipped).toEqual(
      [
        { id: foreign.id, ref: null, reason: 'not_found' },
        { id: missing, ref: null, reason: 'not_found' },
      ].sort((a, b) => byId(a.id, b.id)),
    );
    expect(await taskState(testDb.db, other.workspaceId, foreign.id)).toEqual(foreignBefore);
  });
});

describe('[core:idempotent-batch] the idempotency key', () => {
  it('[core:idempotent-batch] the same key returns the same response, with no new task, revision, activity or occurrence; the order of the tasks does not change the request; another request is a conflict', async () => {
    const recurring = await task('Recurring', { dueDate: '2026-11-20' });
    const plain = await task('Simple');
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
    const reused = key();
    const first = await bulk(pick(recurring, plain), { statusId: fx.statusIds.closed }, reused);
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const again = await bulk(pick(plain, recurring, plain), { statusId: fx.statusIds.closed }, reused);

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(first.response.changed.filter((item) => item.spawnedRef !== null)).toHaveLength(1);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await domainErrorOf(bulk(pick(recurring, plain), { statusId: fx.statusIds.active }, reused))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });
});

describe('[core:batch-close-recurring] closing in bulk creates the occurrences', () => {
  it('[core:batch-close-recurring] one occurrence per recurring task that enters closed; closed to closed, reopening and closing again, and the refused one, generate none; the reminders are redone', async () => {
    const otherClosed = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'z9', name: 'Canceled' });
    const first = await task('First', { dueDate: '2026-11-20', statusId: fx.statusIds.active });
    const second = await task('Second', { dueDate: '2026-11-25', statusId: fx.statusIds.active });
    const alreadyClosed = await task('Already closed', { dueDate: '2026-11-20', statusId: otherClosed.id });
    const marked = await task('Closed one before', { dueDate: '2026-11-20', statusId: fx.statusIds.active });
    const refused = await task('Rejected', { dueDate: '2026-11-20', statusId: fx.statusIds.active });
    for (const item of [first, second, alreadyClosed, marked, refused]) await core.setTaskRecurrence(fx.ctx, item.id, { recurrence: daily }, key(), NOW);
    await core.updateTask(fx.ctx, { taskId: marked.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, key(), NOW);
    await core.updateTask(fx.ctx, { taskId: marked.id, expectedRevision: 2, changes: { statusId: fx.statusIds.active } }, key(), NOW);
    const reminder = await insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId: first.id, authorActorId: fx.actorId, fireAt: new Date('2026-11-19T12:00:00.000Z') });

    const { response } = await bulk(
      [...pick(first, second, alreadyClosed), { taskId: marked.id, expectedRevision: 3 }, { taskId: refused.id, expectedRevision: 9 }],
      { statusId: fx.statusIds.closed },
    );

    const spawnedOf = (id: string) => response.changed.find((item) => item.id === id)?.spawnedRef ?? null;
    expect(response.skipped).toEqual([{ id: refused.id, ref: refused.ref, reason: 'conflict' }]);
    expect(spawnedOf(alreadyClosed.id)).toBeNull();
    expect(spawnedOf(marked.id)).toBeNull();
    const firstOccurrence = await core.getTask(fx.ctx, spawnedOf(first.id) ?? '');
    const secondOccurrence = await core.getTask(fx.ctx, spawnedOf(second.id) ?? '');
    expect([firstOccurrence.dueDate, secondOccurrence.dueDate]).toEqual(['2026-11-21', '2026-11-26']);
    expect(firstOccurrence.title).toBe('First');
    for (const item of [refused, alreadyClosed]) expect(await operations(item.id)).not.toContain('spawn_occurrence');
    expect((await operations(marked.id)).filter((operation) => operation === 'spawn_occurrence')).toHaveLength(1);
    const lastBulk = (await activityOf(testDb.db, fx.workspaceId, first.id)).at(-1);
    expect(lastBulk).toMatchObject({ operation: 'bulk_update_tasks', after: { statusId: fx.statusIds.closed, spawned: { taskId: firstOccurrence.id, ref: firstOccurrence.ref } } });
    const [stored] = await testDb.db.select({ fireAt: reminders.fireAt }).from(reminders).where(eq(reminders.id, reminder.id));
    expect(stored?.fireAt).toBeNull();

    const moved = await insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId: secondOccurrence.id, authorActorId: fx.actorId });
    await bulk(pick(secondOccurrence), { dueDate: '2026-12-10' });
    const [refreshed] = await testDb.db.select({ fireAt: reminders.fireAt }).from(reminders).where(eq(reminders.id, moved.id));
    expect(refreshed?.fireAt).toEqual(zonedInstant('2026-12-09', '09:00', 'America/Sao_Paulo'));
  });
});
