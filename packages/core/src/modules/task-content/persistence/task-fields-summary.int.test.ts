import type { CreateFieldInput, FieldDef, TaskFieldValues } from '@physalis/contracts';
import { createCoreFixture, createList, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let secondListId: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the summaries with fields');
  secondListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
});

const TODAY = '2026-11-10';
const key = () => randomUUID();

function task(title: string, overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

async function field(name: string, type: CreateFieldInput['type'], options: string[] = [], listIds: string[] = [fx.listId]): Promise<FieldDef> {
  const input = { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds };
  return (await core.createField(fx.ctx, input, key())).response;
}

const set = (taskId: string, changes: { fieldId: string; value: string | number | null }[]) => core.setTaskFields(fx.ctx, taskId, { changes }, key());

async function listed(): Promise<Record<string, TaskFieldValues>> {
  const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
  return Object.fromEntries(page.items.map((item) => [item.title, item.fields]));
}

describe('[core:summary-with-fields] field values in the task reads', () => {
  it('[core:summary-with-fields] the list brings fields only of the active ones (a number as a number, an option by id), {} with no value, on a full page of tasks with and without a value', async () => {
    const [client, effort, due, level] = [
      await field('Client', 'text'),
      await field('Effort', 'number'),
      await field('Delivery', 'date'),
      await field('Level', 'dropdown', ['Lowest', 'Highest']),
    ];
    const high = level.options[1];
    if (high === undefined) throw new Error('options missing');
        for (let index = 0; index < 12; index += 1) {
      const created = await task(`Task ${String(index).padStart(2, '0')}`);
      if (index % 2 === 0) {
        await set(created.id, [
          { fieldId: client.id, value: `Client ${String(index)}` },
          { fieldId: effort.id, value: index + 0.5 },
          { fieldId: due.id, value: '2026-11-16' },
          { fieldId: level.id, value: high.id },
        ]);
      } else if (index === 5) {
        await set(created.id, [{ fieldId: effort.id, value: 0 }]);
      }
    }

    const items = [];
    let cursor: string | null = null;
    do {
      const page = await core.listTasks(fx.ctx, { listId: fx.listId, limit: 5, cursor });
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(items).toHaveLength(12);
    for (const item of items) {
      const index = Number(item.title.slice(-2));
      if (index % 2 === 0) {
        expect(item.fields).toEqual({ [client.id]: `Client ${String(index)}`, [effort.id]: index + 0.5, [due.id]: '2026-11-16', [level.id]: high.id });
      } else if (index === 5) {
        expect(item.fields).toEqual({ [effort.id]: 0 });
      } else {
        expect(item.fields).toEqual({});
      }
    }
    expect(items.find((item) => item.title === 'Task 02')?.fields[effort.id]).toBe(2.5);
  });

  it('[core:summary-with-fields] the list, the subtasks, "My work", the search and the archived ones bring the same values', async () => {
    const [client, effort] = [await field('Client', 'text'), await field('Effort', 'number')];
    const mother = await task('Zebra parent', { dueDate: TODAY, assigneeActorId: fx.actorId });
    const child = await task('Zebra child', { parentTaskId: mother.id });
    const archived = await task('Zebra archived');
    await set(mother.id, [{ fieldId: client.id, value: 'Acme' }]);
    await set(child.id, [{ fieldId: effort.id, value: 3 }]);
    await set(archived.id, [{ fieldId: client.id, value: 'Old' }, { fieldId: effort.id, value: 9 }]);
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: archived.revision }] }, key());

    expect((await core.listTasks(fx.ctx, { listId: fx.listId })).items.map((item) => [item.title, item.fields])).toEqual([['Zebra parent', { [client.id]: 'Acme' }]]);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.fields)).toEqual([{ [effort.id]: 3 }]);
    const work = await core.getMyWork(fx.ctx, TODAY, '2026-11-08');
    expect(work.week.items.map((item) => item.fields)).toEqual([{ [client.id]: 'Acme' }]);
    const found = await core.searchTasks(fx.ctx, { q: 'zebra' });
    expect(Object.fromEntries(found.items.map((item) => [item.title, item.fields]))).toEqual({
      'Zebra parent': { [client.id]: 'Acme' },
      'Zebra child': { [effort.id]: 3 },
    });
    const gone = await core.listArchivedTasks(fx.ctx, {});
    expect(gone.items.map((item) => [item.task.title, item.task.fields])).toEqual([['Zebra archived', { [client.id]: 'Old', [effort.id]: 9 }]]);
  });

  it('[core:summary-with-fields] the summary follows writing, changing, clearing, deactivating and reactivating the field', async () => {
    const [client, effort] = [await field('Client', 'text'), await field('Effort', 'number')];
    const target = await task('Target');
    const other = await task('Other');

    await set(target.id, [{ fieldId: client.id, value: 'Acme' }, { fieldId: effort.id, value: 4 }]);
    await set(other.id, [{ fieldId: effort.id, value: 8 }]);
    expect(await listed()).toEqual({ Target: { [client.id]: 'Acme', [effort.id]: 4 }, Other: { [effort.id]: 8 } });

    await set(target.id, [{ fieldId: client.id, value: 'Globex' }]);
    expect((await listed())['Target']).toEqual({ [client.id]: 'Globex', [effort.id]: 4 });

    await set(target.id, [{ fieldId: client.id, value: null }]);
    expect((await listed())['Target']).toEqual({ [effort.id]: 4 });

    await core.updateField(fx.ctx, effort.id, { listIds: [secondListId] }, key());
    expect(await listed()).toEqual({ Target: {}, Other: {} });
    expect((await core.searchTasks(fx.ctx, { q: 'target' })).items.map((item) => item.fields)).toEqual([{}]);
    expect((await core.listTaskFields(fx.ctx, target.id)).fields).toEqual({});

    await core.updateField(fx.ctx, effort.id, { listIds: [fx.listId, secondListId] }, key());
    expect(await listed()).toEqual({ Target: { [effort.id]: 4 }, Other: { [effort.id]: 8 } });
    expect((await core.searchTasks(fx.ctx, { q: 'target' })).items.map((item) => item.fields)).toEqual([{ [effort.id]: 4 }]);
  });

  it('[core:summary-with-fields] another workspace\'s value never appears, and the field active only in another list does not appear', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the summaries');
    const theirTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    const theirs = (await core.createField(other.ctx, { name: 'Client', type: 'text', options: [], listIds: [other.listId] }, key())).response;
    await core.setTaskFields(other.ctx, theirTask.id, { changes: [{ fieldId: theirs.id, value: 'Secreto' }] }, key());
    const elsewhere = await field('Only from another list', 'text', [], [secondListId]);
    const mine = await task('Mine');

    expect(await listed()).toEqual({ Mine: {} });
    expect(elsewhere.listIds).toEqual([secondListId]);
    expect((await core.listTasks(other.ctx, { listId: other.listId })).items.map((item) => item.fields)).toEqual([{ [theirs.id]: 'Secreto' }]);
    expect((await core.listTaskFields(fx.ctx, mine.id)).fields).toEqual({});
  });
});
