import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { WorkspaceId, type TaskOutput } from '@physalis/contracts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { blockCountsFor } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the summaries with blocks');
});

const TODAY = '2026-11-10';
const key = () => randomUUID();

function task(title: string, overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

const block = (blocker: string, blocked: string) => core.createTaskLink(fx.ctx, blocker, { relation: 'blocks', otherTaskId: blocked }, key());
const close = async (taskId: string) => core.updateTask(fx.ctx, { taskId, expectedRevision: (await core.getTask(fx.ctx, taskId)).revision, changes: { statusId: fx.statusIds.closed } }, key());
const reopen = async (taskId: string) => core.updateTask(fx.ctx, { taskId, expectedRevision: (await core.getTask(fx.ctx, taskId)).revision, changes: { statusId: fx.statusIds.notStarted } }, key());
const archive = async (taskId: string) => core.archiveTasks(fx.ctx, { tasks: [{ taskId, expectedRevision: (await core.getTask(fx.ctx, taskId)).revision }] }, key());

async function listed(): Promise<Record<string, [number, number]>> {
  const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
  return Object.fromEntries(page.items.map((item) => [item.title, [item.blockedBy, item.blocking]]));
}

describe('[core:summary-with-blockers] blockedBy and blocking in the task reads', () => {
  it('[core:summary-with-blockers] the list counts only the blocks links of visible, open tasks, and related does not count; a full page with and without a link', async () => {
    const hub = await task('Hub');
    const blockers = [await task('Blocks 1'), await task('Blocks 2')];
    const blocked = [await task('Blocked 1'), await task('Blocked 2'), await task('Blocked 3')];
    for (const blocker of blockers) await block(blocker.id, hub.id);
    for (const item of blocked) await block(hub.id, item.id);
    const related = await task('Related');
    await core.createTaskLink(fx.ctx, hub.id, { relation: 'related', otherTaskId: related.id }, key());
    for (let index = 0; index < 20; index += 1) await task(`Loose ${String(index).padStart(2, '0')}`);

    const found = await listed();

    expect(found['Hub']).toEqual([2, 3]);
    expect(found['Blocks 1']).toEqual([0, 1]);
    expect(found['Blocked 3']).toEqual([1, 0]);
    expect(found['Related']).toEqual([0, 0]);
    expect(found['Loose 07']).toEqual([0, 0]);
    expect(Object.keys(found)).toHaveLength(27);
  });

  it('[core:summary-with-blockers] the count follows closing and reopening the other end, archiving and restoring, and removing the link', async () => {
    const [a, b] = [await task('A'), await task('B')];
    const created = (await block(a.id, b.id)).response;
    expect(await listed()).toMatchObject({ A: [0, 1], B: [1, 0] });

    await close(a.id);
    expect(await listed()).toMatchObject({ A: [0, 1], B: [0, 0] });
    await reopen(a.id);
    expect(await listed()).toMatchObject({ A: [0, 1], B: [1, 0] });

    await close(b.id);
    expect(await listed()).toMatchObject({ A: [0, 0], B: [1, 0] });
    await reopen(b.id);

    await archive(a.id);
    expect((await listed())['B']).toEqual([0, 0]);
    await core.restoreTasks(fx.ctx, { taskIds: [a.id] }, key());
    expect(await listed()).toMatchObject({ A: [0, 1], B: [1, 0] });

    await core.deleteTaskLink(fx.ctx, a.id, created.id, key());
    expect(await listed()).toMatchObject({ A: [0, 0], B: [0, 0] });
  });

  it('[core:summary-with-blockers] the subtasks, "My work", the search and the archived ones bring the same numbers', async () => {
    const mother = await task('Zebra parent', { dueDate: TODAY, assigneeActorId: fx.actorId });
    const child = await task('Zebra child', { parentTaskId: mother.id });
    const archived = await task('Zebra archived');
    const blocker = await task('Another task');
    await block(blocker.id, mother.id);
    await block(child.id, blocker.id);
    await block(archived.id, child.id);
    await archive(archived.id);

    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => [item.blockedBy, item.blocking])).toEqual([[0, 1]]);
    const work = await core.getMyWork(fx.ctx, TODAY, '2026-11-08');
    expect(work.week.items.map((item) => [item.title, item.blockedBy, item.blocking])).toEqual([['Zebra parent', 1, 0]]);
    const found = await core.searchTasks(fx.ctx, { q: 'zebra' });
    expect(Object.fromEntries(found.items.map((item) => [item.title, [item.blockedBy, item.blocking]]))).toEqual({ 'Zebra parent': [1, 0], 'Zebra child': [0, 1] });
    const archivedPage = await core.listArchivedTasks(fx.ctx, {});
    expect(archivedPage.items.map((item) => [item.task.title, item.task.blockedBy, item.task.blocking])).toEqual([['Zebra archived', 0, 1]]);
    await close(child.id);
    expect((await core.listArchivedTasks(fx.ctx, {})).items[0]?.task.blocking).toBe(0);
  });

  it('[core:summary-with-blockers] the number of blocking queries is fixed, whatever the page size', async () => {
    const tasksCreated: TaskOutput[] = [];
    for (let index = 0; index < 30; index += 1) tasksCreated.push(await task(`Task ${String(index)}`));
    for (let index = 1; index < 30; index += 2) await block(tasksCreated[index - 1]?.id ?? '', tasksCreated[index]?.id ?? '');

    const queriesFor = (size: number) =>
      testDb.db.transaction(async (tx) => {
        let queries = 0;
        const counting: Transaction = new Proxy(tx, {
          get(target, property, receiver) {
            if (property === 'select' || property === 'execute') queries += 1;
            const value: unknown = Reflect.get(target, property, receiver);
            return value;
          },
        });
        const counts = await blockCountsFor(counting, WorkspaceId.parse(fx.workspaceId), tasksCreated.slice(0, size).map((item) => item.id));
        return { queries, blocked: counts.blockedBy.size, blocking: counts.blocking.size };
      });

    const small = await queriesFor(2);
    const big = await queriesFor(30);

    expect(small).toEqual({ queries: 2, blocked: 1, blocking: 1 });
    expect(big).toEqual({ queries: 2, blocked: 15, blocking: 15 });
  });
});
