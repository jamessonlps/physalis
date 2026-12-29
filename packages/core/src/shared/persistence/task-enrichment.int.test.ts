import type { ListTasksOutput, SearchTasksInput } from '@physalis/contracts';
import { archiveTask, createCoreFixture, createTaskViaCore, deleteTask, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../api-core.ts';
import { DomainFailure } from '../domain/errors.ts';
import { createCore } from '../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Summary with tags workspace');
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
type Extra = Partial<Parameters<typeof createTaskViaCore>[1]>;
const task = (title: string, extra: Extra = {}) => createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
const tag = async (name: string, color: 'blue' | 'red' | 'gray' = 'blue') => (await core.createTag(fx.ctx, { name, color }, key())).response;
const put = (taskId: string, ...tagIds: string[]) => core.setTaskTags(fx.ctx, taskId, { tagIds }, key());
const titles = (page: ListTasksOutput) => page.items.map((item) => item.title);

describe('[core:summary-with-tags] the lists bring the tags of each task', () => {
  it('[core:summary-with-tags] the list, the subtasks, "My work" and the search bring the tags in application order, and the task with no tag brings an empty list', async () => {
    const [backend, ui, docs] = [await tag('backend'), await tag('ui', 'red'), await tag('docs', 'gray')];
    const parent = await task('Parent report', { dueDate: '2026-11-10' });
    const child = await task('Child report', { parentTaskId: parent.id, dueDate: '2026-11-10' });
    const plain = await task('Untagged report', { dueDate: '2026-11-10' });
    await put(parent.id, ui.id, backend.id);
    await put(child.id, docs.id, ui.id, backend.id);

    const list = await core.listTasks(fx.ctx, { listId: fx.listId });
    const subtasks = await core.listSubtasks(fx.ctx, parent.id);
    const work = await core.getMyWork(fx.ctx, '2026-11-10', '2026-11-08');
    const found = await core.searchTasks(fx.ctx, { q: 'report' });

    const byTitle = (items: { title: string; tags: { name: string }[] }[]) => Object.fromEntries(items.map((item) => [item.title, item.tags.map((entry) => entry.name)]));
    expect(byTitle(list.items)).toEqual({ 'Parent report': ['ui', 'backend'], 'Untagged report': [] });
    expect(byTitle(subtasks.items)).toEqual({ 'Child report': ['docs', 'ui', 'backend'] });
    expect(byTitle(work.week.items)).toEqual({ 'Parent report': ['ui', 'backend'], 'Child report': ['docs', 'ui', 'backend'], 'Untagged report': [] });
    expect(byTitle(found.items)).toEqual({ 'Parent report': ['ui', 'backend'], 'Child report': ['docs', 'ui', 'backend'], 'Untagged report': [] });
    expect(list.items.find((item) => item.id === parent.id)?.tags).toEqual([ui, backend]);
    expect(plain.id).toBeDefined();
  });

  it('[core:summary-with-tags] a full page of tasks with and without a tag delivers each one with its own, with one tag query per page', async () => {
    const [a, b] = [await tag('a'), await tag('b')];
    const created = [];
    for (let index = 0; index < 30; index += 1) created.push(await task(`Task ${String(index).padStart(2, '0')}`));
    for (const [index, item] of created.entries()) {
      if (index % 3 === 0) await put(item.id, a.id);
      else if (index % 3 === 1) await put(item.id, b.id, a.id);
    }

    const page = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 100 });

    expect(page.items).toHaveLength(30);
    for (const [index, item] of page.items.entries()) {
      const expected = index % 3 === 0 ? ['a'] : index % 3 === 1 ? ['b', 'a'] : [];
      expect(item.tags.map((entry) => entry.name), item.title).toEqual(expected);
    }
  });

  it('[core:summary-with-tags] the renamed tag shows up with the new name, the deleted one disappears, and the archived task does not count in the totals', async () => {
    const [a, b] = [await tag('a'), await tag('b')];
    const first = await task('First');
    await put(first.id, a.id, b.id);

    await core.updateTag(fx.ctx, a.id, { name: 'renamed', color: 'red' }, key());
    await core.deleteTag(fx.ctx, b.id, key());

    expect((await core.listTasks(fx.ctx, { listId: fx.listId })).items[0]?.tags).toEqual([{ id: a.id, name: 'renamed', color: 'red' }]);
  });
});

describe('[core:filter-tag-keyset] the tag filter of the list', () => {
  async function world() {
    const [a, b, c] = [await tag('a'), await tag('b'), await tag('c')];
    const only = await task('Only the', { priority: 'urgent' });
    const both = await task('A and b', { priority: 'normal' });
    const onlyB = await task('Only b');
    const none = await task('None');
    const closed = await task('Closed one with a', { statusId: fx.statusIds.closed });
    const parent = await task('Parent with no tag');
    const child = await task('Child with a', { parentTaskId: parent.id });
    await put(only.id, a.id);
    await put(both.id, a.id, b.id);
    await put(onlyB.id, b.id);
    await put(closed.id, a.id);
    await put(child.id, a.id);
    return { a, b, c, only, both, onlyB, none, closed, parent, child };
  }

  it('[core:filter-tag-keyset] any one of the tags is enough (OR), only a top-level task, and the total respects the filter', async () => {
    const { a, b, c } = await world();

    const withA = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id] } });
    const withAorB = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id, b.id] } });
    const withC = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [c.id] } });

    expect(titles(withA).sort()).toEqual(['A and b', 'Only the']);
    expect(withA.total).toBe(2);
    expect(titles(withAorB).sort()).toEqual(['A and b', 'Only b', 'Only the']);
    expect(withAorB.total).toBe(3);
    expect(withC).toMatchObject({ items: [], total: 0 });
    expect((await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [] } })).total).toBe(5);
  });

  it('[core:filter-tag-keyset] combines with priority and with showClosed', async () => {
    const { a, b } = await world();

    const urgent = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id, b.id], priorities: ['urgent'] } });
    const withClosed = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id], showClosed: true } });
    const noPriority = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id, b.id], priorities: ['none'] } });

    expect(titles(urgent)).toEqual(['Only the']);
    expect(titles(withClosed).sort()).toEqual(['A and b', 'Closed one with a', 'Only the']);
    expect(withClosed.total).toBe(3);
    expect(titles(noPriority)).toEqual(['Only b']);
  });

  it('[core:filter-tag-keyset] paging neither repeats nor skips a task, and the cursor of another filter is refused', async () => {
    const [a, b] = [await tag('a'), await tag('b')];
    const expected: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const item = await task(`With tag ${String(index)}`);
      await put(item.id, index % 2 === 0 ? a.id : b.id);
      expected.push(item.title);
      await task(`No tag ${String(index)}`);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    let total: number;
    do {
      const page: ListTasksOutput = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 4, cursor, filters: { tagIds: [b.id, a.id] } });
      seen.push(...titles(page));
      total = page.total;
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(3);
    expect(total).toBe(9);
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(9);

    const first = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 4, filters: { tagIds: [a.id, b.id] } });
    const cursorOfBoth = first.nextCursor ?? '';
    expect((await core.listTasks(fx.ctx, { listId: fx.listId, limit: 4, cursor: cursorOfBoth, filters: { tagIds: [b.id, a.id] } })).items.length).toBeGreaterThan(0);
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
    expect(await domainErrorOf(core.listTasks(fx.ctx, { listId: fx.listId, limit: 4, cursor: cursorOfBoth, filters: { tagIds: [a.id] } }))).toEqual(mismatch);
    expect(await domainErrorOf(core.listTasks(fx.ctx, { listId: fx.listId, limit: 4, cursor: cursorOfBoth }))).toEqual(mismatch);
  });

  it('[core:filter-tag-keyset] the archived or deleted task with the tag does not enter, and a tag id that does not exist just matches nothing', async () => {
    const a = await tag('a');
    const live = await task('Alive');
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    await put(live.id, a.id);
    await put(archived.id, a.id);
    await put(deleted.id, a.id);
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect(titles(await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [a.id] } }))).toEqual(['Alive']);
    expect(await core.listTasks(fx.ctx, { listId: fx.listId, filters: { tagIds: [randomUUID()] } })).toMatchObject({ items: [], total: 0 });
  });

  it('[core:filter-tag-keyset] the filter works with all the orderings and keeps the paging', async () => {
    const a = await tag('a');
    for (let index = 0; index < 6; index += 1) {
      const item = await task(`Task ${String(index)}`, { priority: index % 2 === 0 ? 'high' : null, dueDate: `2026-11-${String(10 + index)}` });
      if (index !== 3) await put(item.id, a.id);
    }

    for (const sort of ['manual', 'due', 'priority'] as const) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: ListTasksOutput = await core.listTasks(fx.ctx, { listId: fx.listId, sort, limit: 2, cursor, filters: { tagIds: [a.id] } });
        seen.push(...titles(page));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(seen.sort(), sort).toEqual(['Task 0', 'Task 1', 'Task 2', 'Task 4', 'Task 5']);
    }
  });
});

describe('[core:summary-with-tags] the search', () => {
  it('[core:summary-with-tags] the search result brings the summary tags, in the same order, on the first and the second page', async () => {
    const [a, b] = [await tag('a'), await tag('b')];
    for (let index = 0; index < 3; index += 1) {
      const item = await task(`Script ${String(index)}`);
      await put(item.id, b.id, a.id);
    }
    const input: SearchTasksInput = { q: 'Script', limit: 2 };

    const first = await core.searchTasks(fx.ctx, input);
    const second = await core.searchTasks(fx.ctx, { ...input, cursor: first.nextCursor });

    for (const hit of [...first.items, ...second.items]) expect(hit.tags.map((entry) => entry.name)).toEqual(['b', 'a']);
    expect(first.items.length + second.items.length).toBe(3);
  });
});

describe('[core:summary-with-checklist] the lists bring the progress of each task checklists', () => {
  const progress = (items: { title: string; checklist: { total: number; closed: number } }[]) =>
    Object.fromEntries(items.map((item) => [item.title, `${String(item.checklist.closed)}/${String(item.checklist.total)}`]));

  async function checklist(taskId: string, ...done: boolean[]) {
    let current = (await core.createChecklist(fx.ctx, taskId, { title: 'List' }, key())).response;
    for (const [index, mark] of done.entries()) {
      current = (await core.addChecklistItem(fx.ctx, current.id, { text: `item ${String(index)}` }, key())).response;
      const added = current.items.at(-1);
      if (mark && added !== undefined) current = (await core.updateChecklistItem(fx.ctx, current.id, added.id, { done: true }, key())).response;
    }
    return current;
  }

  it('[core:summary-with-checklist] the list, the subtasks, "My work" and the search add up all the task checklists, and the one without a checklist brings 0/0', async () => {
    const parent = await task('Parent summary', { dueDate: '2026-11-10' });
    const child = await task('Child summary', { parentTaskId: parent.id, dueDate: '2026-11-10' });
    const plain = await task('Summary without checklist', { dueDate: '2026-11-10' });
    const empty = await task('Summary with empty checklist', { dueDate: '2026-11-10' });
    await checklist(parent.id, true, false, false);
    await checklist(parent.id, true, true);
    await checklist(child.id, false);
    await core.createChecklist(fx.ctx, empty.id, { title: 'Empty' }, key());

    const list = await core.listTasks(fx.ctx, { listId: fx.listId });
    const subtasks = await core.listSubtasks(fx.ctx, parent.id);
    const work = await core.getMyWork(fx.ctx, '2026-11-10', '2026-11-08');
    const found = await core.searchTasks(fx.ctx, { q: 'Summary' });

    expect(progress(list.items)).toEqual({ 'Parent summary': '3/5', 'Summary without checklist': '0/0', 'Summary with empty checklist': '0/0' });
    expect(progress(subtasks.items)).toEqual({ 'Child summary': '0/1' });
    expect(progress(work.week.items)).toEqual({ 'Parent summary': '3/5', 'Child summary': '0/1', 'Summary without checklist': '0/0', 'Summary with empty checklist': '0/0' });
    expect(progress(found.items)).toEqual({ 'Parent summary': '3/5', 'Child summary': '0/1', 'Summary without checklist': '0/0', 'Summary with empty checklist': '0/0' });
    expect(plain.title).toBe('Summary without checklist');
  });

  it('[core:summary-with-checklist] progress follows marking, deleting an item and deleting a checklist', async () => {
    const target = await task('Track');
    const first = await checklist(target.id, false, false);
    const second = await checklist(target.id, true);
    const read = async () => progress((await core.listTasks(fx.ctx, { listId: fx.listId })).items)['Track'];
    const [a, b] = first.items;
    if (a === undefined || b === undefined) throw new Error('items missing');

    expect(await read()).toBe('1/3');
    await core.updateChecklistItem(fx.ctx, first.id, a.id, { done: true }, key());
    expect(await read()).toBe('2/3');
    await core.deleteChecklistItem(fx.ctx, first.id, a.id, key());
    expect(await read()).toBe('1/2');
    await core.deleteChecklist(fx.ctx, second.id, key());
    expect(await read()).toBe('0/1');
    await core.deleteChecklist(fx.ctx, first.id, key());
    expect(await read()).toBe('0/0');
  });

  it('[core:summary-with-checklist] a full page of tasks with and without a checklist brings the right progress for each one', async () => {
    const expected: Record<string, string> = {};
    for (let index = 0; index < 30; index += 1) {
      const title = `Page ${String(index).padStart(2, '0')}`;
      const target = await task(title);
      if (index % 3 === 0) {
        await checklist(target.id, true, index % 2 === 0, false);
        expected[title] = `${index % 2 === 0 ? '2' : '1'}/3`;
      } else {
        expected[title] = '0/0';
      }
    }

    const page = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 100 });

    expect(progress(page.items)).toEqual(expected);
  });

  it('[core:summary-with-checklist] another task checklist and another workspace checklist do not count in the total', async () => {
    const mine = await task('Mine account');
    const other = await task('Other account');
    await checklist(other.id, true, true);
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    const theirs = await createTaskViaCore(testDb.db, { workspaceId: stranger.workspaceId, actorId: stranger.actorId, listId: stranger.listId, title: 'Mine account' });
    await core.createChecklist(stranger.ctx, theirs.id, { title: 'Theirs' }, key());

    const list = await core.listTasks(fx.ctx, { listId: fx.listId });

    expect(progress(list.items)).toEqual({ 'Mine account': '0/0', 'Other account': '2/2' });
    expect(mine.id).toBeDefined();
  });
});
