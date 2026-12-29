import { ValidationError, type Checklist } from '@physalis/contracts';
import { activity, checklistItems, checklists, idempotencyKeys, items } from '@physalis/db';
import {
  archiveTask,
  createChecklist as insertChecklist,
  createCoreFixture,
  createTaskViaCore,
  deleteTask,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the checklists');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const key = () => randomUUID();

async function task(title = 'Task') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function checklist(taskId: string, title = 'List') {
  return (await core.createChecklist(fx.ctx, taskId, { title }, key())).response;
}

async function withItems(taskId: string, ...texts: string[]): Promise<Checklist> {
  let current = await checklist(taskId);
  for (const text of texts) current = (await core.addChecklistItem(fx.ctx, current.id, { text }, key())).response;
  return current;
}

const itemTexts = (value: Checklist) => value.items.map((item) => item.text);

const checklistActivities = async (taskId: string) =>
  (
    await testDb.db
      .select({
        operation: activity.operation,
        before: activity.before,
        after: activity.after,
        revision: activity.revision,
        actorId: activity.actorId,
        itemId: activity.itemId,
      })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId)))
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).filter((row) => row.operation.includes('checklist'));

const itemRows = async (checklistId: string) =>
  testDb.db
    .select({ id: checklistItems.id, text: checklistItems.text, done: checklistItems.done, position: checklistItems.position })
    .from(checklistItems)
    .where(and(eq(checklistItems.workspaceId, fx.workspaceId), eq(checklistItems.checklistId, checklistId)))
    .orderBy(asc(checklistItems.position), asc(checklistItems.id));

const checklistRows = async (taskId: string) =>
  testDb.db
    .select({ id: checklists.id, title: checklists.title })
    .from(checklists)
    .where(and(eq(checklists.workspaceId, fx.workspaceId), eq(checklists.itemId, taskId)))
    .orderBy(asc(checklists.createdAt), asc(checklists.id));

describe('[core:checklist-crud] creating, reading, renaming and deleting', () => {
  it('[core:checklist-crud] creating, listing by creation and id, renaming and deleting the checklist (the items disappear)', async () => {
    const target = await task();

    const first = await core.createChecklist(fx.ctx, target.id, { title: 'Review' }, key());
    const second = await core.createChecklist(fx.ctx, target.id, { title: 'Delivery' }, key());

    expect(first.replayed).toBe(false);
    expect(first.response).toEqual({ id: first.response.id, title: 'Review', items: [] });
    expect((await core.listChecklists(fx.ctx, target.id)).items.map((item) => item.title)).toEqual(['Review', 'Delivery']);
    expect((await core.listChecklists(fx.ctx, target.id)).taskId).toBe(target.id);
    expect((await core.listChecklists(fx.ctx, target.ref)).taskId).toBe(target.id);

    const renamed = await core.renameChecklist(fx.ctx, first.response.id, { title: 'Final review' }, key());
    expect(renamed.response.title).toBe('Final review');
    expect((await checklistRows(target.id)).map((row) => row.title)).toEqual(['Final review', 'Delivery']);

    await core.addChecklistItem(fx.ctx, first.response.id, { text: 'one' }, key());
    const deleted = await core.deleteChecklist(fx.ctx, first.response.id, key());
    expect(deleted.response).toEqual({ id: first.response.id });
    expect((await core.listChecklists(fx.ctx, target.id)).items.map((item) => item.id)).toEqual([second.response.id]);
    expect(await itemRows(first.response.id)).toEqual([]);
  });

  it('[core:checklist-crud] the item starts unchecked and at the end; checking, unchecking, renaming and deleting an item', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b', 'c');

    expect(list.items.map((item) => item.done)).toEqual([false, false, false]);
    expect(itemTexts(list)).toEqual(['a', 'b', 'c']);
    const [a, b, c] = list.items;
    if (a === undefined || b === undefined || c === undefined) throw new Error('items missing');

    const marked = (await core.updateChecklistItem(fx.ctx, list.id, b.id, { done: true }, key())).response;
    expect(marked.items.map((item) => item.done)).toEqual([false, true, false]);
    const unmarked = (await core.updateChecklistItem(fx.ctx, list.id, b.id, { done: false }, key())).response;
    expect(unmarked.items.map((item) => item.done)).toEqual([false, false, false]);
    const renamed = (await core.updateChecklistItem(fx.ctx, list.id, c.id, { text: 'c2', done: true }, key())).response;
    expect(renamed.items.map((item) => [item.text, item.done])).toEqual([
      ['a', false],
      ['b', false],
      ['c2', true],
    ]);
    const removed = (await core.deleteChecklistItem(fx.ctx, list.id, a.id, key())).response;
    expect(itemTexts(removed)).toEqual(['b', 'c2']);
    const repeated = (await core.addChecklistItem(fx.ctx, list.id, { text: 'b' }, key())).response;
    expect(itemTexts(repeated)).toEqual(['b', 'c2', 'b']);
    expect((await core.listChecklists(fx.ctx, target.id)).items).toEqual([repeated]);
  });

  it('[core:checklist-crud] deleting the checklist or the item twice (another key) is not_found of the right resource', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a');
    const [item] = list.items;
    if (item === undefined) throw new Error('item missing');

    await core.deleteChecklistItem(fx.ctx, list.id, item.id, key());
    expect(await domainErrorOf(core.deleteChecklistItem(fx.ctx, list.id, item.id, key()))).toEqual({ kind: 'not_found', resource: 'checklist_item' });
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, list.id, item.id, { done: true }, key()))).toEqual({ kind: 'not_found', resource: 'checklist_item' });
    await core.deleteChecklist(fx.ctx, list.id, key());
    expect(await domainErrorOf(core.deleteChecklist(fx.ctx, list.id, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
    expect(await domainErrorOf(core.renameChecklist(fx.ctx, list.id, { title: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
    expect(await domainErrorOf(core.addChecklistItem(fx.ctx, list.id, { text: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [] }, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
  });

  it('[core:checklist-crud] a subtask can have a checklist, and a task without one returns the empty list', async () => {
    const parent = await task('Parent');
    const child = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Child', parentTaskId: parent.id });

    expect(await core.listChecklists(fx.ctx, parent.id)).toEqual({ taskId: parent.id, items: [] });
    const made = await checklist(child.id, 'From the child');

    expect((await core.listChecklists(fx.ctx, child.id)).items).toEqual([made]);
  });

  it('[core:checklist-crud] a malformed id is validation on the field, and a malformed ref on reading is validation', async () => {
    const target = await task();

    const error = ValidationError.parse(await domainErrorOf(core.renameChecklist(fx.ctx, 'x', { title: 'a' }, key())));
    expect(error.issues[0]?.path).toEqual(['checklistId']);
    const itemError = ValidationError.parse(await domainErrorOf(core.updateChecklistItem(fx.ctx, randomUUID(), 'x', { done: true }, key())));
    expect(itemError.issues[0]?.path).toEqual(['itemId']);
    const empty = ValidationError.parse(await domainErrorOf(core.updateChecklistItem(fx.ctx, randomUUID(), randomUUID(), {}, key())));
    expect(empty.issues).toEqual([{ path: [], code: 'empty_changes' }]);
    const bad = ValidationError.parse(await domainErrorOf(core.createChecklist(fx.ctx, 'x', { title: 'a' }, key())));
    expect(bad.issues[0]?.path).toEqual(['taskId']);
    const locator = ValidationError.parse(await domainErrorOf(core.listChecklists(fx.ctx, 'nothing')));
    expect(locator.issues[0]?.path).toEqual(['task']);
    expect(target.id).toBeDefined();
  });
});

describe('[core:checklist-limits] title and text at the limit', () => {
  it('[core:checklist-limits] a 200-character title and a 500-character item get in; 201 and 501 are refused before the database; the text is stored trimmed and in NFC', async () => {
    const target = await task();

    const long = await core.createChecklist(fx.ctx, target.id, { title: 'a'.repeat(200) }, key());
    const item = await core.addChecklistItem(fx.ctx, long.response.id, { text: 'b'.repeat(500) }, key());
    expect(long.response.title).toHaveLength(200);
    expect(item.response.items[0]?.text).toHaveLength(500);

    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    for (const [attempt, path] of [
      [core.createChecklist(fx.ctx, target.id, { title: 'a'.repeat(201) }, key()), 'title'],
      [core.renameChecklist(fx.ctx, long.response.id, { title: 'a'.repeat(201) }, key()), 'title'],
      [core.addChecklistItem(fx.ctx, long.response.id, { text: 'b'.repeat(501) }, key()), 'text'],
      [core.createChecklist(fx.ctx, target.id, { title: '   ' }, key()), 'title'],
      [core.addChecklistItem(fx.ctx, long.response.id, { text: 'a\u0000b' }, key()), 'text'],
    ] as const) {
      const { issues } = ValidationError.parse(await domainErrorOf(attempt));
      expect(issues[0]?.path).toEqual([path]);
    }
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);

    const trimmed = await core.createChecklist(fx.ctx, target.id, { title: '  Café \n' }, key());
    expect(trimmed.response.title).toBe('Café');
    const nfd = 'Café';
    const normalized = await core.addChecklistItem(fx.ctx, trimmed.response.id, { text: `  ${nfd}  ` }, key());
    expect(normalized.response.items[0]?.text).toBe('Café');
    expect((await checklistRows(target.id)).map((row) => row.title)).toContain('Café');
  });
});

describe('[core:checklist-exact-permutation] reordering the items', () => {
  it('[core:checklist-exact-permutation] reordering stores the requested order and reading returns it, with positions increasing by bytes', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b', 'c', 'd');
    const ids = list.items.map((item) => item.id);
    const wanted = [ids[3], ids[1], ids[0], ids[2]].flatMap((id) => (id === undefined ? [] : [id]));

    const result = await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: wanted }, key());

    expect(result.response.items.map((item) => item.id)).toEqual(wanted);
    expect(itemTexts(result.response)).toEqual(['d', 'b', 'a', 'c']);
    expect((await core.listChecklists(fx.ctx, target.id)).items[0]?.items.map((item) => item.id)).toEqual(wanted);
    const positions = (await itemRows(list.id)).map((row) => row.position);
    expect(positions).toEqual([...positions].sort((x, y) => Buffer.compare(Buffer.from(x), Buffer.from(y))));
    expect(new Set(positions).size).toBe(4);
  });

  it('[core:checklist-exact-permutation] many reordered items keep the byte order (from a0 up to beyond z)', async () => {
    const target = await task();
    const list = await checklist(target.id);
    for (let index = 0; index < 70; index += 1) await core.addChecklistItem(fx.ctx, list.id, { text: `item ${String(index)}` }, key());
    const current = (await core.listChecklists(fx.ctx, target.id)).items[0];
    const reversed = (current?.items ?? []).map((item) => item.id).reverse();

    const result = await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: reversed }, key());

    expect(result.response.items.map((item) => item.id)).toEqual(reversed);
    expect((await core.listChecklists(fx.ctx, target.id)).items[0]?.items.map((item) => item.id)).toEqual(reversed);
  });

  it('[core:checklist-exact-permutation] missing, extra, repeated and an id from another checklist are order_mismatch on itemIds, writing nothing and losing no item', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b', 'c');
    const other = await withItems(target.id, 'x');
    const [a, b, c] = list.items.map((item) => item.id);
    const [x] = other.items.map((item) => item.id);
    if (a === undefined || b === undefined || c === undefined || x === undefined) throw new Error('ids missing');
    const before = await itemRows(list.id);
    const activitiesBefore = (await checklistActivities(target.id)).length;
    const mismatch = { kind: 'validation', issues: [{ path: ['itemIds'], code: 'order_mismatch' }] };

    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [b, a] }, key()))).toEqual(mismatch);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [c, b, a, randomUUID()] }, key()))).toEqual(mismatch);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [a, a, b] }, key()))).toEqual(mismatch);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [a, b, x] }, key()))).toEqual(mismatch);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [] }, key()))).toEqual(mismatch);

    expect(await itemRows(list.id)).toEqual(before);
    expect(await itemRows(other.id)).toHaveLength(1);
    expect((await checklistActivities(target.id)).length).toBe(activitiesBefore);
  });

  it('[core:checklist-exact-permutation] the same order writes nothing (neither position nor activity), and an empty checklist accepts the empty list', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b');
    const empty = await checklist(target.id, 'Empty');
    const before = await itemRows(list.id);
    const activitiesBefore = (await checklistActivities(target.id)).length;

    const same = await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: list.items.map((item) => item.id) }, key());
    const none = await core.reorderChecklistItems(fx.ctx, empty.id, { itemIds: [] }, key());

    expect(same.response).toEqual(list);
    expect(none.response).toEqual(empty);
    expect(await itemRows(list.id)).toEqual(before);
    expect((await checklistActivities(target.id)).length).toBe(activitiesBefore);
  });
});

describe('[core:concurrent-checklist-order] reordering and adding at the same time', () => {
  it('[core:concurrent-checklist-order] they end coherent: the new item goes to the end, or the reorder gives order_mismatch; no item is lost, no database error', async () => {
    for (let round = 0; round < 6; round += 1) {
      const target = await task(`Round ${String(round)}`);
      const list = await withItems(target.id, 'a', 'b', 'c');
      const reversed = list.items.map((item) => item.id).reverse();

      const [reorder, add] = await Promise.allSettled([
        core.reorderChecklistItems(fx.ctx, list.id, { itemIds: reversed }, key()),
        core.addChecklistItem(fx.ctx, list.id, { text: 'new' }, key()),
      ]);

      expect(add.status, `add of the round ${String(round)}`).toBe('fulfilled');
      if (reorder.status === 'rejected') {
        expect(reorder.reason).toBeInstanceOf(DomainFailure);
        expect(reorder.reason instanceof DomainFailure ? reorder.reason.error : null).toEqual({ kind: 'validation', issues: [{ path: ['itemIds'], code: 'order_mismatch' }] });
      }
      expect(reorder.status === 'rejected' && reorder.reason instanceof PersistenceError).toBe(false);
      const finalTexts = itemTexts((await core.listChecklists(fx.ctx, target.id)).items[0] ?? list);
      expect(finalTexts).toHaveLength(4);
      expect([...finalTexts].sort()).toEqual(['a', 'b', 'c', 'new']);
      expect(finalTexts).toEqual(reorder.status === 'rejected' ? ['a', 'b', 'c', 'new'] : ['c', 'b', 'a', 'new']);
    }
  });
});

describe('[core:idempotent-checklist-write] the same key returns the stored response', () => {
  it('[core:idempotent-checklist-write] repeating each of the seven writes with the same key returns the stored response, with no new activity', async () => {
    const target = await task();
    const doomed = await checklist(target.id, 'Ephemeral');
    const created = await core.createChecklist(fx.ctx, target.id, { title: 'Main' }, 'k-create');
    const renamed = await core.renameChecklist(fx.ctx, created.response.id, { title: 'Main 2' }, 'k-rename');
    const added = await core.addChecklistItem(fx.ctx, created.response.id, { text: 'a' }, 'k-add');
    const second = await core.addChecklistItem(fx.ctx, created.response.id, { text: 'b' }, key());
    const [first, other] = second.response.items;
    if (first === undefined || other === undefined) throw new Error('items missing');
    const updated = await core.updateChecklistItem(fx.ctx, created.response.id, first.id, { done: true }, 'k-update');
    const reordered = await core.reorderChecklistItems(fx.ctx, created.response.id, { itemIds: [other.id, first.id] }, 'k-reorder');
    const removed = await core.deleteChecklistItem(fx.ctx, created.response.id, other.id, 'k-del-item');
    const deleted = await core.deleteChecklist(fx.ctx, doomed.id, 'k-del');
    const total = async () => (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length;
    const before = await total();
    const keysBefore = (await idempotencyEntries(testDb.db, fx.workspaceId)).length;

    const again = [
      await core.createChecklist(fx.ctx, target.id, { title: 'Main' }, 'k-create'),
      await core.renameChecklist(fx.ctx, created.response.id, { title: 'Main 2' }, 'k-rename'),
      await core.addChecklistItem(fx.ctx, created.response.id, { text: 'a' }, 'k-add'),
      await core.updateChecklistItem(fx.ctx, created.response.id, first.id, { done: true }, 'k-update'),
      await core.reorderChecklistItems(fx.ctx, created.response.id, { itemIds: [other.id, first.id] }, 'k-reorder'),
      await core.deleteChecklistItem(fx.ctx, created.response.id, other.id, 'k-del-item'),
      await core.deleteChecklist(fx.ctx, doomed.id, 'k-del'),
    ];

    expect(again.map((outcome) => outcome.replayed)).toEqual([true, true, true, true, true, true, true]);
    expect(again.map((outcome) => outcome.response)).toEqual([created, renamed, added, updated, reordered, removed, deleted].map((outcome) => outcome.response));
    expect(await total()).toBe(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).length).toBe(keysBefore);
    expect(await testDb.db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, 'k-add'))).toHaveLength(1);
    expect((await checklistRows(target.id)).map((row) => row.title)).toEqual(['Main 2']);
  });

  it('[core:idempotent-checklist-write] the same key with another request (or another target) is conflict idempotency, in all seven writes', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b');
    const otherList = await checklist(target.id, 'Another');
    const [a, b] = list.items;
    if (a === undefined || b === undefined) throw new Error('items missing');
    await core.createChecklist(fx.ctx, target.id, { title: 'T' }, 'c-create');
    await core.renameChecklist(fx.ctx, list.id, { title: 'R' }, 'c-rename');
    await core.addChecklistItem(fx.ctx, list.id, { text: 'n' }, 'c-add');
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { done: true }, 'c-update');
    await core.deleteChecklistItem(fx.ctx, list.id, b.id, 'c-del-item');
    await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: (await core.listChecklists(fx.ctx, target.id)).items.find((item) => item.id === list.id)?.items.map((item) => item.id).reverse() ?? [] }, 'c-reorder');
    await core.deleteChecklist(fx.ctx, otherList.id, 'c-del');
    const conflict = { kind: 'conflict', reason: 'idempotency' };

    expect(await domainErrorOf(core.createChecklist(fx.ctx, target.id, { title: 'different' }, 'c-create'))).toEqual(conflict);
    expect(await domainErrorOf(core.renameChecklist(fx.ctx, list.id, { title: 'different' }, 'c-rename'))).toEqual(conflict);
    expect(await domainErrorOf(core.addChecklistItem(fx.ctx, list.id, { text: 'different' }, 'c-add'))).toEqual(conflict);
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, list.id, a.id, { done: false }, 'c-update'))).toEqual(conflict);
    expect(await domainErrorOf(core.deleteChecklistItem(fx.ctx, list.id, a.id, 'c-del-item'))).toEqual(conflict);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [a.id] }, 'c-reorder'))).toEqual(conflict);
    expect(await domainErrorOf(core.deleteChecklist(fx.ctx, list.id, 'c-del'))).toEqual(conflict);
  });
});

describe('[core:checklist-person-only] the agent reads, but does not write checklists', () => {
  it('[core:checklist-person-only] the agent is forbidden in the seven writes, before reserving the key, without charging the quota or writing', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const target = await task('Target');
    const list = await withItems(target.id, 'a');
    const [item] = list.items;
    if (item === undefined) throw new Error('item missing');
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const activityBefore = await checklistActivities(target.id);
    const forbidden = { kind: 'forbidden' };

    expect(await domainErrorOf(core.createChecklist(grant.ctx, target.id, { title: 'x' }, 'agent-1'))).toEqual(forbidden);
    expect(await domainErrorOf(core.renameChecklist(grant.ctx, list.id, { title: 'x' }, 'agent-2'))).toEqual(forbidden);
    expect(await domainErrorOf(core.deleteChecklist(grant.ctx, list.id, 'agent-3'))).toEqual(forbidden);
    expect(await domainErrorOf(core.addChecklistItem(grant.ctx, list.id, { text: 'x' }, 'agent-4'))).toEqual(forbidden);
    expect(await domainErrorOf(core.updateChecklistItem(grant.ctx, list.id, item.id, { done: true }, 'agent-5'))).toEqual(forbidden);
    expect(await domainErrorOf(core.deleteChecklistItem(grant.ctx, list.id, item.id, 'agent-6'))).toEqual(forbidden);
    expect(await domainErrorOf(core.reorderChecklistItems(grant.ctx, list.id, { itemIds: [item.id] }, 'agent-7'))).toEqual(forbidden);

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect(await checklistActivities(target.id)).toEqual(activityBefore);
    expect(await core.listChecklists(grant.ctx, target.id)).toEqual({ taskId: target.id, items: [list] });
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.listChecklists({ workspaceId: fx.workspaceId, actorId: stranger.actorId }, target.id))).toEqual(forbidden);
  });
});

describe('[core:checklist-activity] the activity of each write', () => {
  it('[core:checklist-activity] each of the seven writes with effect writes its own activity, with the task\'s item and a null revision, without changing the task\'s revision', async () => {
    const target = await task();
    const stateBefore = await taskState(testDb.db, fx.workspaceId, target.id);
    const list = (await core.createChecklist(fx.ctx, target.id, { title: 'Review' }, key())).response;
    await core.renameChecklist(fx.ctx, list.id, { title: 'Review 2' }, key());
    const withA = (await core.addChecklistItem(fx.ctx, list.id, { text: 'a' }, key())).response;
    const withB = (await core.addChecklistItem(fx.ctx, list.id, { text: 'b' }, key())).response;
    const [a, b] = withB.items;
    if (a === undefined || b === undefined) throw new Error('items missing');
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { done: true }, key());
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { text: 'a2' }, key());
    await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [b.id, a.id] }, key());
    await core.deleteChecklistItem(fx.ctx, list.id, b.id, key());
    await core.deleteChecklist(fx.ctx, list.id, key());

    const rows = await checklistActivities(target.id);

    expect(rows.map((row) => row.operation)).toEqual([
      'create_checklist',
      'rename_checklist',
      'add_checklist_item',
      'add_checklist_item',
      'update_checklist_item',
      'update_checklist_item',
      'reorder_checklist_items',
      'delete_checklist_item',
      'delete_checklist',
    ]);
    for (const row of rows) {
      expect(row.revision).toBeNull();
      expect(row.itemId).toBe(target.id);
      expect(row.actorId).toBe(fx.actorId);
    }
    expect(rows[0]).toMatchObject({ before: null, after: { checklistId: list.id, title: 'Review' } });
    expect(rows[1]).toMatchObject({ before: { title: 'Review' }, after: { title: 'Review 2' } });
    expect(rows[2]).toMatchObject({ before: null, after: { checklistId: list.id, title: 'Review 2', text: 'a' } });
    expect(rows[4]).toMatchObject({ before: { text: 'a', done: false }, after: { text: 'a', done: true } });
    expect(rows[5]).toMatchObject({ before: { text: 'a', done: true }, after: { text: 'a2', done: true } });
    expect(rows[6]).toMatchObject({ before: { itemIds: [a.id, b.id] }, after: { itemIds: [b.id, a.id] } });
    expect(rows[7]).toMatchObject({ before: { title: 'Review 2', text: 'b' }, after: null });
    expect(rows[8]).toMatchObject({ before: { title: 'Review 2', items: 1 }, after: null });
    expect(withA.items).toHaveLength(1);
    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(stateBefore);
  });

  it('[core:checklist-activity] the write with no effect (same title, same text, same mark, same order) only stores the response and writes no activity', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a', 'b');
    const [a, b] = list.items;
    if (a === undefined || b === undefined) throw new Error('items missing');
    const before = (await checklistActivities(target.id)).length;
    const keysBefore = (await idempotencyEntries(testDb.db, fx.workspaceId)).length;

    await core.renameChecklist(fx.ctx, list.id, { title: ' List ' }, key());
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { text: 'a', done: false }, key());
    await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [a.id, b.id] }, key());

    expect((await checklistActivities(target.id)).length).toBe(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).length).toBe(keysBefore + 3);
  });

  it('[core:checklist-activity] the task\'s history shows the checklist detail in each operation, with no field changes', async () => {
    const target = await task();
    const list = (await core.createChecklist(fx.ctx, target.id, { title: 'Review' }, key())).response;
    await core.renameChecklist(fx.ctx, list.id, { title: 'Review 2' }, key());
    const added = (await core.addChecklistItem(fx.ctx, list.id, { text: 'a' }, key())).response;
    const [a] = added.items;
    if (a === undefined) throw new Error('item missing');
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { done: true }, key());
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { text: 'a2' }, key());
    await core.updateChecklistItem(fx.ctx, list.id, a.id, { done: false }, key());
    await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [a.id] }, key());
    await core.deleteChecklistItem(fx.ctx, list.id, a.id, key());
    await core.deleteChecklist(fx.ctx, list.id, key());

    const history = (await core.listTaskActivity(fx.ctx, target.id, {})).items.filter((entry) => entry.operation.includes('checklist'));

    const detail = (checklistId: string, title: string, rest: Record<string, unknown>) => ({
      kind: 'checklist',
      checklistId,
      title,
      text: null,
      previousTitle: null,
      previousText: null,
      done: null,
      ...rest,
    });
    expect(history.map((entry) => [entry.operation, entry.detail])).toEqual([
      ['create_checklist', detail(list.id, 'Review', {})],
      ['rename_checklist', detail(list.id, 'Review 2', { previousTitle: 'Review' })],
      ['add_checklist_item', detail(list.id, 'Review 2', { text: 'a' })],
      ['update_checklist_item', detail(list.id, 'Review 2', { text: 'a', done: true })],
      ['update_checklist_item', detail(list.id, 'Review 2', { text: 'a2', previousText: 'a' })],
      ['update_checklist_item', detail(list.id, 'Review 2', { text: 'a2', done: false })],
      ['delete_checklist_item', detail(list.id, 'Review 2', { text: 'a2' })],
      ['delete_checklist', detail(list.id, 'Review 2', {})],
    ]);
    expect(history.every((entry) => entry.changes.length === 0 && entry.revision === null)).toBe(true);
  });
});

describe('[core:checklist-archived-task] archived or deleted task', () => {
  it('[core:checklist-archived-task] the writes give task_archived without writing; reading the checklists is not_found', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a');
    const [item] = list.items;
    if (item === undefined) throw new Error('item missing');
    await archiveTask(testDb.db, target.id);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const archived = { kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] };

    expect(await domainErrorOf(core.createChecklist(fx.ctx, target.id, { title: 'x' }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.renameChecklist(fx.ctx, list.id, { title: 'x' }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.deleteChecklist(fx.ctx, list.id, key()))).toEqual(archived);
    expect(await domainErrorOf(core.addChecklistItem(fx.ctx, list.id, { text: 'x' }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, list.id, item.id, { done: true }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.deleteChecklistItem(fx.ctx, list.id, item.id, key()))).toEqual(archived);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [item.id] }, key()))).toEqual(archived);
    expect(await domainErrorOf(core.listChecklists(fx.ctx, target.id))).toEqual({ kind: 'not_found', resource: 'task' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect(await itemRows(list.id)).toHaveLength(1);
  });

  it('[core:checklist-archived-task] a deleted or nonexistent task is not_found (its checklist too), on reading and writing', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a');
    await deleteTask(testDb.db, target.id);

    expect(await domainErrorOf(core.listChecklists(fx.ctx, target.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.createChecklist(fx.ctx, target.id, { title: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.createChecklist(fx.ctx, randomUUID(), { title: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.addChecklistItem(fx.ctx, list.id, { text: 'x' }, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
    expect(await domainErrorOf(core.deleteChecklist(fx.ctx, list.id, key()))).toEqual({ kind: 'not_found', resource: 'checklist' });
  });
});

describe('[core:checklist-other-workspace] what belongs to another workspace is not_found', () => {
  it('[core:checklist-other-workspace] a task, checklist and item from another workspace are not_found on every read and write; an item of another checklist of the same task too', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const theirTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    const created = await insertChecklist(testDb.db, { workspaceId: other.workspaceId, itemId: theirTask.id, items: [{ text: 'theirs' }] });
    const theirs = created.checklist;
    const theirItem = created.items[0];
    const target = await task();
    const mine = await withItems(target.id, 'a');
    const sibling = await withItems(target.id, 'x');
    const [mineItem] = mine.items;
    const [siblingItem] = sibling.items;
    if (theirItem === undefined || mineItem === undefined || siblingItem === undefined) throw new Error('items missing');
    const before = await workspaceSnapshot(testDb.db, other.workspaceId);
    const task404 = { kind: 'not_found', resource: 'task' };
    const list404 = { kind: 'not_found', resource: 'checklist' };
    const item404 = { kind: 'not_found', resource: 'checklist_item' };

    expect(await domainErrorOf(core.listChecklists(fx.ctx, theirTask.id))).toEqual(task404);
    expect(await domainErrorOf(core.listChecklists(fx.ctx, 'TASK-999'))).toEqual(task404);
    expect(await domainErrorOf(core.createChecklist(fx.ctx, theirTask.id, { title: 'x' }, key()))).toEqual(task404);
    expect(await domainErrorOf(core.renameChecklist(fx.ctx, theirs.id, { title: 'x' }, key()))).toEqual(list404);
    expect(await domainErrorOf(core.deleteChecklist(fx.ctx, theirs.id, key()))).toEqual(list404);
    expect(await domainErrorOf(core.addChecklistItem(fx.ctx, theirs.id, { text: 'x' }, key()))).toEqual(list404);
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, theirs.id, theirItem.id, { done: true }, key()))).toEqual(list404);
    expect(await domainErrorOf(core.deleteChecklistItem(fx.ctx, theirs.id, theirItem.id, key()))).toEqual(list404);
    expect(await domainErrorOf(core.reorderChecklistItems(fx.ctx, theirs.id, { itemIds: [theirItem.id] }, key()))).toEqual(list404);
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, mine.id, theirItem.id, { done: true }, key()))).toEqual(item404);
    expect(await domainErrorOf(core.updateChecklistItem(fx.ctx, mine.id, siblingItem.id, { done: true }, key()))).toEqual(item404);
    expect(await domainErrorOf(core.deleteChecklistItem(fx.ctx, mine.id, siblingItem.id, key()))).toEqual(item404);

    expect(await workspaceSnapshot(testDb.db, other.workspaceId)).toEqual(before);
    expect(await itemRows(sibling.id)).toHaveLength(1);
    expect((await core.listChecklists(other.ctx, theirTask.id)).items.map((item) => item.items.map((entry) => entry.text))).toEqual([['theirs']]);
  });
});

describe('[core:checklist-deleted-during-write] writing and deleting the checklist at the same time', () => {
  it('[core:checklist-deleted-during-write] the deletion in progress (with the task locked) makes whoever marks wait and, once confirmed, the item is not_found, with no database error', async () => {
    const target = await task();
    const list = await withItems(target.id, 'a');
    const [item] = list.items;
    if (item === undefined) throw new Error('item missing');
    const deleting = await holdLock(testDb.db, async (tx) => {
      await tx.select({ id: items.id }).from(items).where(eq(items.id, target.id)).for('no key update');
      await tx.delete(checklists).where(and(eq(checklists.workspaceId, fx.workspaceId), eq(checklists.id, list.id)));
    });
    const marking = domainErrorOf(core.updateChecklistItem(fx.ctx, list.id, item.id, { done: true }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'whoever checks waits for the deletion',
    });
    await deleting.release();

    expect(await marking).toEqual({ kind: 'not_found', resource: 'checklist' });
    expect(await checklistRows(target.id)).toEqual([]);
  });

  it('[core:checklist-deleted-during-write] marking and deleting at the same time end coherent: marked and then deleted, or not_found, never a database error', async () => {
    for (let round = 0; round < 8; round += 1) {
      const target = await task(`Round ${String(round)}`);
      const list = await withItems(target.id, 'a');
      const [item] = list.items;
      if (item === undefined) throw new Error('item missing');

      const [mark, remove] = await Promise.allSettled([
        core.updateChecklistItem(fx.ctx, list.id, item.id, { done: true }, key()),
        core.deleteChecklist(fx.ctx, list.id, key()),
      ]);

      expect(remove.status, `deletion of the round ${String(round)}`).toBe('fulfilled');
      if (mark.status === 'rejected') {
        expect(mark.reason).toBeInstanceOf(DomainFailure);
        expect(mark.reason instanceof DomainFailure ? mark.reason.error : null).toEqual({ kind: 'not_found', resource: 'checklist' });
      } else {
        expect(mark.value.response.items[0]?.done).toBe(true);
      }
      expect(mark.status === 'rejected' && mark.reason instanceof PersistenceError).toBe(false);
      expect(await checklistRows(target.id)).toEqual([]);
      expect(await itemRows(list.id)).toEqual([]);
    }
  });
});
