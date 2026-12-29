import { type ArchiveTasksInput, type ListArchivedTasksOutput, type TaskOutput } from '@physalis/contracts';
import {
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  endSession,
  grantAgentSession,
  insertTaskRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the archived');
});

function create(title: string, extra: { parentTaskId?: string; ctx?: CoreFixture['ctx']; listId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, {
    ...(extra.ctx ?? fx.ctx),
    listId: extra.listId ?? fx.listId,
    title,
    ...(extra.parentTaskId === undefined ? {} : { parentTaskId: extra.parentTaskId }),
  });
}

const input = (list: readonly TaskOutput[]): ArchiveTasksInput => ({ tasks: list.map((task) => ({ taskId: task.id, expectedRevision: task.revision })) });

async function archive(list: readonly TaskOutput[], ctx: CoreFixture['ctx'] = fx.ctx): Promise<void> {
  const current = await Promise.all(list.map((task) => core.getTask(fx.ctx, task.id)));
  await core.archiveTasks(ctx, input(current), randomUUID());
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

async function archivedAtOf(taskId: string): Promise<string> {
  const result = await testDb.pool.query<{ at: Date }>('SELECT archived_at AS at FROM items WHERE id = $1', [taskId]);
  return result.rows[0]?.at.toISOString() ?? '';
}

const titles = (page: ListArchivedTasksOutput) => page.items.map((item) => item.task.title);

async function pages(limit: number, q?: string): Promise<ListArchivedTasksOutput[]> {
  const result: ListArchivedTasksOutput[] = [];
  let cursor: string | null = null;
  do {
    const page: ListArchivedTasksOutput = await core.listArchivedTasks(fx.ctx, { limit, ...(q === undefined ? {} : { q }), cursor });
    result.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return result;
}

describe('[core:archived-list] the archived list', () => {
  it('[core:archived-list] most recent first; the subtask archived with its parent stays out and the one archived earlier shows up; subtaskCount and total', async () => {
    const mother = await create('Mother archived');
    const [kept, second] = [await create('Child A', { parentTaskId: mother.id }), await create('Child B', { parentTaskId: mother.id })];
    const earlier = await create('Child from before', { parentTaskId: mother.id });
    const deletedChild = await create('Child deleted', { parentTaskId: mother.id });
    await deleteTask(testDb.db, deletedChild.id);
    const older = await create('More old');
    const middle = await create('From the middle');
    const lonely = await create('Active mother');
    const orphan = await create('Subtask alone', { parentTaskId: lonely.id });
    const active = await create('Active one');
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const last = await create('More recent');
    await archive([earlier]);
    await archive([older]);
    await archive([middle]);
    await archive([orphan]);
    await archive([mother]);
    await archive([last], { workspaceId: fx.workspaceId, actorId: other.actor.id });

    const page = await core.listArchivedTasks(fx.ctx, {});

    expect(titles(page)).toEqual(['More recent', 'Mother archived', 'Subtask alone', 'From the middle', 'More old']);
    expect(page.nextCursor).toBeNull();
    expect(page.total).toBe(5);
    expect(page.items.map((item) => item.subtaskCount)).toEqual([0, 2, 0, 0, 0]);
    expect(page.items.map((item) => item.archivedByActorId)).toEqual([other.actor.id, fx.actorId, fx.actorId, fx.actorId, fx.actorId]);
    expect(page.items.map((item) => item.archivedAt)).toEqual(await Promise.all([last, mother, orphan, middle, older].map((task) => archivedAtOf(task.id))));
    expect(page.items[1]?.task).toMatchObject({ id: mother.id, ref: mother.ref, listId: fx.listId, statusId: fx.statusIds.notStarted, statusGroup: 'not_started', parentTaskId: null, subtasks: { total: 0, closed: 0 } });
    expect(page.items[2]?.task).toMatchObject({ id: orphan.id, parentTaskId: lonely.id });
    for (const hidden of [active, lonely, deletedChild, kept, second, earlier]) expect(page.items.map((item) => item.task.id)).not.toContain(hidden.id);
  });

  it('[core:archived-list] who archived it comes from the most recent activity with after.archivedAt (restoring and archiving again changes it), from the session undo, or from the author without an activity', async () => {
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const second = { workspaceId: fx.workspaceId, actorId: other.actor.id };
    const swapped = await create('Archived one by two people');
    await archive([swapped]);
    await core.restoreTasks(fx.ctx, { taskIds: [swapped.id] }, randomUUID());
    await archive([swapped], second);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const byAgent = (await core.createTask(grant.ctx, { listId: fx.listId, title: 'Created by the agent' }, randomUUID(), new Date())).response;
    await endSession(core, fx.ctx, grant.sessionId);
    await core.undoAgentSession(second, grant.sessionId, randomUUID());
    const raw = await insertTaskRow(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, statusId: fx.statusIds.notStarted, authorActorId: fx.agentActorId, title: 'Saved directly', ref: 'TASK-9001' });
    await archiveTask(testDb.db, raw.item.id);

    const page = await core.listArchivedTasks(fx.ctx, {});

    const authorOf = (title: string) => page.items.find((item) => item.task.title === title)?.archivedByActorId;
    expect(authorOf('Archived one by two people')).toBe(other.actor.id);
    expect(authorOf('Created by the agent')).toBe(other.actor.id);
    expect(byAgent.ref).toBe(page.items.find((item) => item.task.title === 'Created by the agent')?.task.ref);
    expect(authorOf('Saved directly')).toBe(fx.agentActorId);
  });

  it('[core:archived-list] never shows or counts a task from another workspace, and the total of each workspace counts only its own', async () => {
    const mine = await create('Mine');
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const theirs = await create('Unrelated', { ctx: other.ctx, listId: other.listId });
    const extra = await create('Unrelated 2', { ctx: other.ctx, listId: other.listId });
    await archive([mine]);
    await core.archiveTasks(other.ctx, { tasks: [{ taskId: theirs.id, expectedRevision: 1 }, { taskId: extra.id, expectedRevision: 1 }] }, randomUUID());

    const page = await core.listArchivedTasks(fx.ctx, {});
    const otherPage = await core.listArchivedTasks(other.ctx, {});
    const searched = await core.listArchivedTasks(fx.ctx, { q: 'Unrelated' });

    expect(titles(page)).toEqual(['Mine']);
    expect(page.total).toBe(1);
    expect(otherPage.total).toBe(2);
    expect(searched.items).toEqual([]);
    expect(searched.total).toBe(1);
    expect(await errorOf(core.listArchivedTasks({ workspaceId: fx.workspaceId, actorId: other.actorId }, {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:archived-search-keyset] search and pagination of the archived', () => {
  it('[core:archived-search-keyset] q matches the title without accent and without case sensitivity, the exact ref, and the wildcards count literally; the total ignores the search', async () => {
    const report = await create('Monthly résumé');
    const coffee = await create('Morning café');
    const upper = await create('CAFÉ with milk');
    const percent = await create('100% ready');
    const plain = await create('Unrelated');
    await archive([report]);
    await archive([coffee]);
    await archive([upper]);
    await archive([percent]);
    await archive([plain]);

    const search = async (q: string) => core.listArchivedTasks(fx.ctx, { q });

    expect(titles(await search('resume'))).toEqual(['Monthly résumé']);
    expect(titles(await search('  RÉSUMÉ  '))).toEqual(['Monthly résumé']);
    expect(titles(await search('cafe'))).toEqual(['CAFÉ with milk', 'Morning café']);
    expect(titles(await search(report.ref.toLowerCase()))).toEqual(['Monthly résumé']);
    expect(titles(await search(` ${plain.ref} `))).toEqual(['Unrelated']);
    expect(titles(await search('100%'))).toEqual(['100% ready']);
    expect(titles(await search('%'))).toEqual(['100% ready']);
    expect(titles(await search('_'))).toEqual([]);
    expect(titles(await search('none of this'))).toEqual([]);
    expect(titles(await search('   '))).toHaveLength(5);
    expect((await search('resume')).total).toBe(5);
    expect((await search('none of this')).total).toBe(5);
    expect(await errorOf(search('a\u0000b'))).toEqual({ kind: 'validation', issues: [{ path: ['q'], code: 'invalid_character' }] });
  });

  it('[core:archived-search-keyset] paging neither repeats nor skips, even with new archivings and restorings between the pages', async () => {
    const created: TaskOutput[] = [];
    for (let index = 1; index <= 7; index += 1) {
      const task = await create(`Task ${String(index)}`);
      created.push(task);
      await archive([task]);
    }
    const newest = [...created].reverse();

    const first = await core.listArchivedTasks(fx.ctx, { limit: 3 });
    expect(titles(first)).toEqual(newest.slice(0, 3).map((task) => task.title));
    expect(first.nextCursor).not.toBeNull();
    expect(first.total).toBe(7);

    const extra = await create('Arrived midway');
    await archive([extra]);
    await core.restoreTasks(fx.ctx, { taskIds: [created[6]?.id ?? ''] }, randomUUID());
    const second = await core.listArchivedTasks(fx.ctx, { limit: 3, cursor: first.nextCursor });
    const third = await core.listArchivedTasks(fx.ctx, { limit: 3, cursor: second.nextCursor });

    expect(titles(second)).toEqual(['Task 4', 'Task 3', 'Task 2']);
    expect(titles(third)).toEqual(['Task 1']);
    expect(third.nextCursor).toBeNull();
    expect(second.total).toBe(7);
    expect(titles(await core.listArchivedTasks(fx.ctx, { limit: 2 }))).toEqual(['Arrived midway', 'Task 6']);
  });

  it('[core:archived-search-keyset] tasks archived at the same instant come out by descending id, without repeating or skipping between the pages', async () => {
    const batch: TaskOutput[] = [];
    for (let index = 1; index <= 5; index += 1) batch.push(await create(`Batch ${String(index)}`));
    await archive(batch);
    const stamps = await Promise.all(batch.map((task) => archivedAtOf(task.id)));
    expect(new Set(stamps).size).toBe(1);

    const all = await pages(2);

    expect(all.map((page) => page.items.length)).toEqual([2, 2, 1]);
    expect(all.flatMap((page) => page.items.map((item) => item.task.id))).toEqual(batch.map((task) => task.id).sort().reverse());
  });

  it('[core:archived-search-keyset] search also pages; a cursor from another search is cursor_query_mismatch and text that is not a cursor is invalid_cursor', async () => {
    for (let index = 1; index <= 5; index += 1) await archive([await create(`Café ${String(index)}`)]);
    await archive([await create('Résumé')]);

    const coffee = await pages(2, 'cafe');

    expect(coffee.map((page) => page.items.length)).toEqual([2, 2, 1]);
    expect(coffee.flatMap((page) => titles(page))).toEqual(['Café 5', 'Café 4', 'Café 3', 'Café 2', 'Café 1']);
    const cursor = coffee[0]?.nextCursor ?? '';
    expect(await errorOf(core.listArchivedTasks(fx.ctx, { q: 'resume', cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(await errorOf(core.listArchivedTasks(fx.ctx, { cursor }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
    expect(await errorOf(core.listArchivedTasks(fx.ctx, { cursor: 'this-is-not-a-cursor' }))).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
  });
});
