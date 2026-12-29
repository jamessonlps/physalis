import type { BulkChanges, CreateFieldInput, FieldDef, Recurrence, TaskOutput } from '@physalis/contracts';
import {
  activityOf,
  createCoreFixture,
  createList,
  createTag,
  createTaskViaCore,
  insertReminderRow,
  openTestDb,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { reminders } from '@physalis/db';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { zonedInstant } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Undo batch workspace');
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

function task(title = 'Task of the batch', overrides: Record<string, unknown> = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

async function field(name: string, type: CreateFieldInput['type'], options: string[] = []): Promise<FieldDef> {
  const input = { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds: [fx.listId] };
  return (await core.createField(fx.ctx, input, key())).response;
}

async function bulk(list: TaskOutput[], changes: BulkChanges) {
  const { response } = await core.bulkUpdateTasks(fx.ctx, { tasks: list.map((item) => ({ taskId: item.id, expectedRevision: item.revision })), changes }, key(), NOW);
  return response;
}

const stepsOf = (changed: { id: string; revision: number }[]) => changed.map((item) => ({ taskId: item.id, revision: item.revision }));
const undo = (steps: { taskId: string; revision: number }[], idempotencyKey: string = key()) => core.undoBulkUpdateTasks(fx.ctx, { steps }, idempotencyKey);
const tagsOf = async (taskId: string) => (await core.listTaskTags(fx.ctx, taskId)).items.map((tag) => tag.id);
const fieldsOf = async (taskId: string) => (await core.listTaskFields(fx.ctx, taskId)).fields;

describe('[core:batch-undo-by-revision] undoing the batch', () => {
  it('[core:batch-undo-by-revision] restores core, tags and fields, raises the revision, writes the undo activity and redoes the reminders', async () => {
    const [a, b] = [await createTag(testDb.db, { workspaceId: fx.workspaceId }), await createTag(testDb.db, { workspaceId: fx.workspaceId })];
    const client = await field('Client', 'text');
    const points = await field('Points', 'number');
    const target = await task('Back', { dueDate: '2026-11-20' });
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [a.id] }, key());
    await core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: client.id, value: 'Old' }, { fieldId: points.id, value: 5 }] }, key());
    const reminder = await insertReminderRow(testDb.db, { workspaceId: fx.workspaceId, itemId: target.id, authorActorId: fx.actorId });
    const before = await taskState(testDb.db, fx.workspaceId, target.id);
    const changed = await bulk([target], {
      priority: 'high',
      dueDate: '2026-11-30',
      addTagIds: [b.id],
      removeTagIds: [a.id],
      fields: [
        { fieldId: client.id, value: 'New' },
        { fieldId: points.id, value: null },
      ],
    });

    const { response, replayed } = await undo(stepsOf(changed.changed));

    expect(replayed).toBe(false);
    expect(response).toEqual({ items: [{ id: target.id, ref: target.ref, effect: 'restored', reason: null, keptOccurrence: null }] });
    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toMatchObject({ revision: 3, priority: before.priority, dueDate: '2026-11-20' });
    expect(await tagsOf(target.id)).toEqual([a.id]);
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'Old', [points.id]: 5 });
    const last = (await activityOf(testDb.db, fx.workspaceId, target.id)).at(-1);
    expect(last).toMatchObject({
      operation: 'undo_bulk_update_tasks',
      revision: 3,
      before: { priority: 'high', dueDate: '2026-11-30', tagIds: [b.id], fields: { [client.id]: 'New', [points.id]: null } },
      after: { priority: null, dueDate: '2026-11-20', tagIds: [a.id], fields: { [client.id]: 'Old', [points.id]: 5 } },
    });
    const entry = (await core.listTaskActivity(fx.ctx, target.id, {})).items.at(-1);
    expect(entry?.changes).toEqual([
      { field: 'priority', from: 'high', to: null },
      { field: 'dueDate', from: '2026-11-30', to: '2026-11-20' },
    ]);
    const [stored] = await testDb.db.select({ fireAt: reminders.fireAt }).from(reminders).where(eq(reminders.id, reminder.id));
    expect(stored?.fireAt).toEqual(zonedInstant('2026-11-19', '09:00', 'America/Sao_Paulo'));
  });

  it('[core:batch-undo-by-revision] a task changed afterwards (core, tag or field), archived, with a tag, field or option from before that no longer exists, or with a revision that is not from a batch, stays kept', async () => {
    const [a, b] = [await createTag(testDb.db, { workspaceId: fx.workspaceId }), await createTag(testDb.db, { workspaceId: fx.workspaceId })];
    const client = await field('Client', 'text');
    const phase = await field('Phase', 'dropdown', ['Idea', 'Done']);
    const [idea, done] = phase.options;
    if (idea === undefined || done === undefined) throw new Error('options missing');
    const otherList = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const names = ['core', 'tag', 'field', 'archived', 'deleted tag', 'removed option', 'field deactivated', 'intact'];
    const created = await Promise.all(names.map((name) => task(name)));
    const byName = new Map(names.map((name, index) => [name, created[index]]));
    const get = (name: string) => {
      const found = byName.get(name);
      if (found === undefined) throw new Error(name);
      return found;
    };
    for (const item of created) {
      await core.setTaskTags(fx.ctx, item.id, { tagIds: [a.id] }, key());
      await core.setTaskFields(fx.ctx, item.id, { changes: [{ fieldId: phase.id, value: idea.id }] }, key());
    }
    const changed = await bulk(
      ['core', 'tag', 'field', 'archived'].map(get),
      { priority: 'high', addTagIds: [b.id], removeTagIds: [a.id], fields: [{ fieldId: phase.id, value: done.id }, { fieldId: client.id, value: 'New' }] },
    );
    const tagOnly = await bulk([get('deleted tag')], { addTagIds: [b.id], removeTagIds: [a.id] });
    const optionOnly = await bulk([get('removed option')], { fields: [{ fieldId: phase.id, value: done.id }] });
    const fieldOnly = await bulk([get('field deactivated')], { fields: [{ fieldId: client.id, value: 'New' }] });
    const revised = await core.getTask(fx.ctx, get('core').id);
    await core.updateTask(fx.ctx, { taskId: revised.id, expectedRevision: revised.revision, changes: { priority: 'urgent' } }, key(), NOW);
    await core.setTaskTags(fx.ctx, get('tag').id, { tagIds: [b.id, a.id] }, key());
    await core.setTaskFields(fx.ctx, get('field').id, { changes: [{ fieldId: client.id, value: 'Another' }] }, key());
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: get('archived').id, expectedRevision: 2 }] }, key());

    const first = await undo(stepsOf(changed.changed.filter((item) => ['core', 'tag', 'field', 'archived'].map((name) => get(name).id).includes(item.id))));
    expect(first.response.items.map((item) => [item.effect, item.reason])).toEqual(Array.from({ length: 4 }, () => ['kept', 'changed_after_bulk']));

    await core.deleteTag(fx.ctx, a.id, key());
    const second = await undo(stepsOf(tagOnly.changed));
    expect(second.response.items).toEqual([{ id: get('deleted tag').id, ref: get('deleted tag').ref, effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: null }]);

    const restoredOptions = [{ id: done.id, label: done.label, color: done.color }];
    await core.updateField(fx.ctx, phase.id, { options: restoredOptions }, key());
    const third = await undo(stepsOf(optionOnly.changed));
    expect(third.response.items[0]?.effect).toBe('kept');

    await core.updateField(fx.ctx, client.id, { listIds: [otherList.list.id] }, key());
    const fourth = await undo(stepsOf(fieldOnly.changed));
    expect(fourth.response.items[0]?.effect).toBe('kept');

    const untouched = get('intact');
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const notBulk = await undo([{ taskId: untouched.id, revision: 1 }]);
    expect(notBulk.response.items).toEqual([{ id: untouched.id, ref: untouched.ref, effect: 'kept', reason: 'changed_after_bulk', keptOccurrence: null }]);
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).activity).toBe(snapshot.activity);
    expect(await tagsOf(get('deleted tag').id)).toEqual([b.id]);
    expect(await fieldsOf(get('removed option').id)).toMatchObject({ [phase.id]: done.id });
    for (const name of ['core', 'field']) expect((await taskState(testDb.db, fx.workspaceId, get(name).id)).priority).not.toBeNull();
  });

  it('[core:batch-undo-by-revision] a nonexistent task or one from another workspace is not_found, writing nothing and storing no key', async () => {
    const other = await createCoreFixture(testDb.db, 'Neighboring undo workspace');
    const foreign = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId });
    const mine = await task();
    const changed = await bulk([mine], { priority: 'high' });
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);

    for (const strange of [randomUUID(), foreign.id]) {
      expect(await domainErrorOf(undo([...stepsOf(changed.changed), { taskId: strange, revision: 2 }]))).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
  });

  it('[core:batch-undo-by-revision] the occurrence created by the batch stays and comes in keptOccurrence; reopening and closing again does not duplicate it; the repeat of the key returns the stored one', async () => {
    const recurring = await task('Recurring', { dueDate: '2026-11-20', statusId: fx.statusIds.active });
    const plain = await task('Simple', { statusId: fx.statusIds.active });
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: daily }, key(), NOW);
    const changed = await bulk([recurring, plain], { statusId: fx.statusIds.closed });
    const spawnedRef = changed.changed.find((item) => item.id === recurring.id)?.spawnedRef ?? null;
    expect(spawnedRef).not.toBeNull();
    const reused = key();

    const { response } = await undo(stepsOf(changed.changed), reused);

    expect(response.items).toEqual(
      [
        { id: recurring.id, ref: recurring.ref, effect: 'restored', reason: null, keptOccurrence: spawnedRef },
        { id: plain.id, ref: plain.ref, effect: 'restored', reason: null, keptOccurrence: null },
      ].sort((x, y) => byId(x.id, y.id)),
    );
    expect((await taskState(testDb.db, fx.workspaceId, recurring.id)).statusId).toBe(fx.statusIds.active);
    expect((await core.getTask(fx.ctx, spawnedRef ?? '')).archivedAt).toBeNull();
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    expect(await undo(stepsOf(changed.changed), reused)).toEqual({ response, replayed: true });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await domainErrorOf(undo([{ taskId: plain.id, revision: 2 }], reused))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    const reopened = await core.getTask(fx.ctx, recurring.id);
    const closedAgain = await core.updateTask(fx.ctx, { taskId: recurring.id, expectedRevision: reopened.revision, changes: { statusId: fx.statusIds.closed } }, key(), NOW);
    expect(closedAgain.response.spawnedRef).toBeNull();
    expect((await activityOf(testDb.db, fx.workspaceId, recurring.id)).filter((row) => row.operation === 'spawn_occurrence')).toHaveLength(1);
  });
});
