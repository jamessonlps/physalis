import type { ListTasksInput, ListTasksOutput } from '@physalis/contracts';
import {
  addStatus,
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  deleteTask,
  openTestDb,
  setTaskPosition,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listTasks } from './list-tasks.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the list');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

type Extra = Parameters<typeof createTaskViaCore>[1];

function create(title: string, extra: Partial<Extra> = {}) {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

function read(input: Omit<ListTasksInput, 'listId'> = {}): Promise<ListTasksOutput> {
  return listTasks(testDb.db, fx.ctx, { listId: fx.listId, ...input });
}

const titles = (page: ListTasksOutput): string[] => page.items.map((item) => item.title);

async function walk(
  input: Omit<ListTasksInput, 'listId' | 'cursor' | 'limit'>,
  limit: number,
  from: string | null = null,
): Promise<ListTasksOutput[]> {
  const pages: ListTasksOutput[] = [];
  let cursor = from;
  do {
    const page: ListTasksOutput = await read({ ...input, limit, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null && pages.length < 50);
  if (cursor !== null) throw new Error('the pagination did not finish');
  return pages;
}

async function seedMixed(): Promise<void> {
  const statusIds = [fx.statusIds.notStarted, fx.statusIds.active, fx.statusIds.closed];
  const priorities = ['urgent', 'high', 'normal', null] as const;
  for (let index = 0; index < 13; index += 1) {
    await create(`Mixed ${String(index).padStart(2, '0')}`, {
      statusId: statusIds[index % 3] ?? fx.statusIds.notStarted,
      dueDate: index % 4 === 0 ? null : `2026-11-${String(10 + (index % 5))}`,
      priority: priorities[index % 4] ?? null,
    });
  }
}

describe('[core:list-ordering] order of the list tasks', () => {
  it('[core:list-ordering] the list returns the task as the summary the screens use: without a description, with the status group and the subtasks', async () => {
    const task = await create('Full summary', {
      descriptionMd: 'Long text that the list does not take',
      taskType: 'bug',
      priority: 'high',
      startDate: '2026-11-01',
      dueDate: '2026-11-20',
      assigneeActorId: fx.agentActorId,
      estimateMinutes: 90,
      statusId: fx.statusIds.active,
    });

    const page = await read();

    expect(page.items).toEqual([
      {
        id: task.id,
        ref: 'TASK-1',
        title: 'Full summary',
        listId: fx.listId,
        parentTaskId: null,
        statusId: fx.statusIds.active,
        statusGroup: 'active',
        priority: 'high',
        taskType: 'bug',
        startDate: '2026-11-01',
        dueDate: '2026-11-20',
        assigneeActorId: fx.agentActorId,
        estimateMinutes: 90,
        position: 'a0',
        revision: 1,
        updatedByActorId: fx.actorId,
        updatedAt: task.updatedAt,
        subtasks: { total: 0, closed: 0 },
        tags: [],
        checklist: { total: 0, closed: 0 },
        fields: {},
        blockedBy: 0,
        blocking: 0,
      },
    ]);
    expect(JSON.stringify(page)).not.toContain('Long text');
  });

  it('[core:list-ordering] manual: status group, status position and, within the status, position in bytes and id', async () => {
    const extra = await addStatus(testDb.db, {
      workspaceId: fx.workspaceId,
      listId: fx.listId,
      group: 'not_started',
      position: 'a0',
      name: 'To do 2',
    });
    await create('N-1');
    await create('A-1', { statusId: fx.statusIds.active });
    await create('N-2');
    await create('C-1', { statusId: fx.statusIds.closed });
    await create('A-2', { statusId: fx.statusIds.active });
    const upper = await create('N-3');
    const inExtra = await create('X-1', { statusId: extra.id });
    const tieA = await create('T-1');
    const tieB = await create('T-2');
    await setTaskPosition(testDb.db, upper.id, 'B0');
    await setTaskPosition(testDb.db, tieA.id, 'a5');
    await setTaskPosition(testDb.db, tieB.id, 'a5');

    const page = await read({ filters: { showClosed: true } });

    expect(titles(page)).toEqual(['N-3', 'N-1', 'N-2', 'T-1', 'T-2', 'X-1', 'A-1', 'A-2', 'C-1']);
    expect(inExtra.statusId).toBe(extra.id);
    expect(page.items.map((item) => item.statusGroup)).toEqual([
      'not_started',
      'not_started',
      'not_started',
      'not_started',
      'not_started',
      'not_started',
      'active',
      'active',
      'closed',
    ]);
  });

  it('[core:list-ordering] due: ascending due date within the status, no date at the end, then position and id', async () => {
    await create('D-no-date-1');
    await create('D-20', { dueDate: '2026-11-20' });
    await create('D-05', { dueDate: '2026-11-05' });
    await create('D-no-date-2');
    const earlier = await create('D-05-before', { dueDate: '2026-11-05' });
    await create('D-year-1', { dueDate: '0001-01-01' });
    await create('D-year-9999', { dueDate: '9999-12-31' });
    await create('D-active', { statusId: fx.statusIds.active, dueDate: '2026-01-01' });
    await setTaskPosition(testDb.db, earlier.id, 'a05');

    const page = await read({ sort: 'due' });

    expect(titles(page)).toEqual([
      'D-year-1',
      'D-05-before',
      'D-05',
      'D-20',
      'D-year-9999',
      'D-no-date-1',
      'D-no-date-2',
      'D-active',
    ]);
  });

  it('[core:list-ordering] priority: urgent, high, normal and no priority within the status, then position and id', async () => {
    await create('P-without-1');
    await create('P-high', { priority: 'high' });
    await create('P-urgent', { priority: 'urgent' });
    await create('P-normal', { priority: 'normal' });
    await create('P-without-2');
    const first = await create('P-urgent-before', { priority: 'urgent' });
    await create('P-active-without', { statusId: fx.statusIds.active });
    await create('P-active-urgent', { statusId: fx.statusIds.active, priority: 'urgent' });
    await setTaskPosition(testDb.db, first.id, 'Z0');

    const page = await read({ sort: 'priority' });

    expect(titles(page)).toEqual([
      'P-urgent-before',
      'P-urgent',
      'P-high',
      'P-normal',
      'P-without-1',
      'P-without-2',
      'P-active-urgent',
      'P-active-without',
    ]);
  });

  it('[core:list-ordering] sort does not cross the statuses: a more urgent task in a later status still comes after', async () => {
    await create('Active one urgent', { statusId: fx.statusIds.active, priority: 'urgent', dueDate: '2020-01-01' });
    await create('First normal', { priority: 'normal', dueDate: '2030-01-01' });

    for (const sort of ['manual', 'due', 'priority'] as const) {
      expect(titles(await read({ sort })), sort).toEqual(['First normal', 'Active one urgent']);
    }
  });

  it('[core:list-ordering] subtasks are left out: the list only has the top-level ones', async () => {
    const parent = await create('Parent');
    await create('Child', { parentTaskId: parent.id });

    expect(titles(await read())).toEqual(['Parent']);
  });
});

describe('[core:paginated-list] keyset pagination', () => {
  it('[core:paginated-list] going through all the pages returns each task once and in order, on any ordering', async () => {
    await seedMixed();

    for (const sort of ['manual', 'due', 'priority'] as const) {
      const everything = await read({ sort, limit: 100, filters: { showClosed: true } });
      const pages = await walk({ sort, filters: { showClosed: true } }, 4);

      expect(everything.items).toHaveLength(13);
      expect(pages.map((page) => page.items.length), sort).toEqual([4, 4, 4, 1]);
      expect(pages.flatMap(titles), sort).toEqual(titles(everything));
      expect(new Set(pages.flatMap(titles)).size, sort).toBe(13);
      expect(pages.map((page) => page.nextCursor === null), sort).toEqual([false, false, false, true]);
    }
  });

  it('[core:paginated-list] pages of a single task, in a list with many ties, also neither repeat nor skip', async () => {
    await seedMixed();

    for (const sort of ['manual', 'due', 'priority'] as const) {
      const everything = await read({ sort, limit: 100 });
      const pages = await walk({ sort }, 1);

      expect(pages.flatMap(titles), sort).toEqual(titles(everything));
      expect(pages).toHaveLength(everything.items.length);
    }
  });

  it('[core:paginated-list] the page that fits entirely has no next cursor, and an exact page does not either', async () => {
    await create('Only one');
    await create('Second');

    expect((await read({ limit: 5 })).nextCursor).toBeNull();
    expect((await read({ limit: 2 })).nextCursor).toBeNull();
    expect((await read({ limit: 1 })).nextCursor).not.toBeNull();
  });

  it('[core:paginated-list] an empty list returns no task, a total of zero and no cursor', async () => {
    expect(await read()).toEqual({ items: [], nextCursor: null, total: 0 });
  });

  it('[core:paginated-list] creating a task between the pages neither duplicates nor skips the ones that did not change', async () => {
    for (const sort of ['manual', 'due', 'priority'] as const) {
      fx = await createCoreFixture(testDb.db, `Workspace of the pagination ${sort}`);
      await seedMixed();
      const input = { sort, filters: { showClosed: true } } as const;
      const original = titles(await read({ ...input, limit: 100 }));
      const first = await read({ ...input, limit: 5 });

      await create('New early', { priority: 'urgent', dueDate: '2020-01-01' });
      await create('New late', { statusId: fx.statusIds.closed, dueDate: '2030-01-01' });
      const afterInsert = titles(await read({ ...input, limit: 100 }));
      const rest = (await walk(input, 5, first.nextCursor)).flatMap(titles);

      const lastSeen = afterInsert.indexOf(titles(first).at(-1) ?? '');
      expect(rest, sort).toEqual(afterInsert.slice(lastSeen + 1));
      const seen = [...titles(first), ...rest];
      expect(new Set(seen).size, sort).toBe(seen.length);
      expect(seen.filter((title) => original.includes(title)), sort).toEqual(original);
      expect(seen, sort).toContain('New late');
      if (sort !== 'manual') expect(rest, sort).not.toContain('New early');
    }
  });
});

describe('[core:list-total] the list total with the filters', () => {
  it('[core:list-total] counts all the pages, is the same on each page and does not count subtasks, archived, deleted or closed ones', async () => {
    await seedMixed();
    const parent = await create('Parent with children');
    await create('Child', { parentTaskId: parent.id });
    const archived = await create('Archived one');
    const deleted = await create('Deleted one');
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    const pages = await walk({}, 3);
    const withClosed = await read({ filters: { showClosed: true }, limit: 1 });

    expect(pages.map((page) => page.total)).toEqual(pages.map(() => 10));
    expect(pages.flatMap(titles)).toHaveLength(10);
    expect(withClosed.total).toBe(14);
  });

  it('[core:list-total] changes with the filters: priority, type, assignee, text and showClosed', async () => {
    await create('Alfa', { priority: 'urgent', taskType: 'bug', assigneeActorId: fx.actorId });
    await create('Beta', { priority: 'urgent', taskType: 'task' });
    await create('Gama', { taskType: 'bug', statusId: fx.statusIds.closed });

    expect((await read()).total).toBe(2);
    expect((await read({ filters: { showClosed: true } })).total).toBe(3);
    expect((await read({ filters: { priorities: ['urgent'] } })).total).toBe(2);
    expect((await read({ filters: { priorities: ['none'], showClosed: true } })).total).toBe(1);
    expect((await read({ filters: { taskTypes: ['bug'] } })).total).toBe(1);
    expect((await read({ filters: { taskTypes: ['bug'], showClosed: true } })).total).toBe(2);
    expect((await read({ filters: { assigneeActorId: fx.actorId } })).total).toBe(1);
    expect((await read({ filters: { q: 'alf' } })).total).toBe(1);
    expect((await read({ filters: { q: 'nonexistent' } })).total).toBe(0);
  });

  it('[core:list-total] with the page smaller than the total, the total stays that of the whole list', async () => {
    await seedMixed();

    const page = await read({ limit: 2, filters: { showClosed: true } });

    expect(page.items).toHaveLength(2);
    expect(page.total).toBe(13);
  });
});

describe('[core:list-filters] list filters', () => {
  async function seedFilters(): Promise<void> {
    await create('Launch résumé', { priority: 'urgent', taskType: 'bug', assigneeActorId: fx.actorId });
    await create('Supplier resume', { priority: 'high', taskType: 'task', assigneeActorId: fx.agentActorId });
    await create('Meeting 100% ready', { priority: 'normal', taskType: 'task' });
    await create('Meeting 1000 people', { taskType: 'research' });
    await create('Rename a_b', { taskType: 'milestone' });
    await create('Rename aXb');
    await create('Path C:\\temp');
    await create('Task in progress', { priority: 'urgent', statusId: fx.statusIds.active });
    await create('Old done one', { priority: 'normal', statusId: fx.statusIds.closed });
    await create('Tenth task');
  }

  it('[core:list-filters] priorities: named, none (no priority) and both together', async () => {
    await seedFilters();

    expect(titles(await read({ filters: { priorities: ['urgent'] } }))).toEqual(['Launch résumé', 'Task in progress']);
    expect(titles(await read({ filters: { priorities: ['none'] } }))).toEqual([
      'Meeting 1000 people',
      'Rename a_b',
      'Rename aXb',
      'Path C:\\temp',
      'Tenth task',
    ]);
    expect(titles(await read({ filters: { priorities: ['high', 'normal'], showClosed: true } }))).toEqual([
      'Supplier resume',
      'Meeting 100% ready',
      'Old done one',
    ]);
    expect(titles(await read({ filters: { priorities: ['high', 'none'] } }))).toEqual([
      'Supplier resume',
      'Meeting 1000 people',
      'Rename a_b',
      'Rename aXb',
      'Path C:\\temp',
      'Tenth task',
    ]);
  });

  it('[core:list-filters] task types and assignee, and the empty filter does not filter', async () => {
    await seedFilters();

    expect(titles(await read({ filters: { taskTypes: ['bug', 'milestone'] } }))).toEqual(['Launch résumé', 'Rename a_b']);
    expect(titles(await read({ filters: { assigneeActorId: fx.agentActorId } }))).toEqual(['Supplier resume']);
    expect(titles(await read({ filters: { assigneeActorId: fx.actorId, taskTypes: ['task'] } }))).toEqual([]);
    expect((await read({ filters: { priorities: [], taskTypes: [], q: '  ' } })).total).toBe(9);
  });

  it('[core:list-filters] showClosed: the closed group stays out by default and comes in when requested', async () => {
    await seedFilters();

    expect(titles(await read())).not.toContain('Old done one');
    expect(titles(await read({ filters: { showClosed: false } }))).not.toContain('Old done one');
    expect(titles(await read({ filters: { showClosed: true } })).at(-1)).toBe('Old done one');
  });

  it('[core:list-filters] q finds the snippet of the title without accent and without case sensitivity', async () => {
    await seedFilters();

    const expected = ['Launch résumé', 'Supplier resume'];
    expect(titles(await read({ filters: { q: 'resume' } }))).toEqual(expected);
    expect(titles(await read({ filters: { q: 'RÉSUMÉ' } }))).toEqual(expected);
    expect(titles(await read({ filters: { q: 'launch' } }))).toEqual(['Launch résumé']);
    expect(titles(await read({ filters: { q: 'MEETING' } }))).toEqual(['Meeting 100% ready', 'Meeting 1000 people']);
    expect(titles(await read({ filters: { q: ' progress ' } }))).toEqual(['Task in progress']);
  });

  it('[core:list-filters] the LIKE wildcards count as text: percent sign, underscore and backslash', async () => {
    await seedFilters();

    expect(titles(await read({ filters: { q: '100%' } }))).toEqual(['Meeting 100% ready']);
    expect(titles(await read({ filters: { q: '%' } }))).toEqual(['Meeting 100% ready']);
    expect(titles(await read({ filters: { q: 'a_b' } }))).toEqual(['Rename a_b']);
    expect(titles(await read({ filters: { q: '_' } }))).toEqual(['Rename a_b']);
    expect(titles(await read({ filters: { q: 'C:\\temp' } }))).toEqual(['Path C:\\temp']);
    expect(titles(await read({ filters: { q: '\\' } }))).toEqual(['Path C:\\temp']);
    expect(titles(await read({ filters: { q: '100_' } }))).toEqual([]);
  });

  it('[core:list-filters] q with SQL inside is only text: it matches nothing and does not damage the database', async () => {
    await seedFilters();

    expect(titles(await read({ filters: { q: "'; drop table items; --" } }))).toEqual([]);
    expect(titles(await read({ filters: { q: "' or '1'='1" } }))).toEqual([]);
    expect((await read()).total).toBe(9);
  });

  it('[core:list-filters] q equal to a ref finds the task by the ref, without case sensitivity, and not by prefix', async () => {
    await seedFilters();

    expect(titles(await read({ filters: { q: 'task-1' } }))).toEqual(['Launch résumé']);
    expect(titles(await read({ filters: { q: 'TASK-10' } }))).toEqual(['Tenth task']);
    expect(titles(await read({ filters: { q: 'Task-11' } }))).toEqual([]);
  });

  it('[core:list-filters] the filters combine (AND) and keep holding across the pages', async () => {
    await seedFilters();

    const filters: ListTasksInput['filters'] = { priorities: ['urgent', 'normal'], q: 'e', showClosed: true };
    const pages = await walk({ filters }, 1);

    const expected = ['Launch résumé', 'Meeting 100% ready', 'Task in progress', 'Old done one'];
    expect(pages.flatMap(titles)).toEqual(expected);
    expect(pages.map((page) => page.total)).toEqual([4, 4, 4, 4]);
  });
});

describe('[core:cursor-from-other-query] cursor bound to the query', () => {
  const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };
  const invalid = { kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] };

  async function firstCursor(input: Omit<ListTasksInput, 'listId'> = {}): Promise<string> {
    await create('One item');
    await create('Two');
    await create('Three');
    const page = await read({ ...input, limit: 1 });
    if (page.nextCursor === null) throw new Error('there should be another page');
    return page.nextCursor;
  }

  it('[core:cursor-from-other-query] holds for the same query, with another limit and equivalent filters', async () => {
    const cursor = await firstCursor({ sort: 'due', filters: { priorities: ['none'] } });

    const next = await read({ sort: 'due', filters: { priorities: ['none', 'none'] }, cursor, limit: 5 });

    expect(titles(next)).toEqual(['Two', 'Three']);
  });

  it('[core:cursor-from-other-query] a cursor of another ordering, of other filters or of other text is a validation error on cursor', async () => {
    const cursor = await firstCursor({ sort: 'manual' });

    expect(await domainErrorOf(read({ sort: 'due', cursor }))).toEqual(mismatch);
    expect(await domainErrorOf(read({ sort: 'manual', cursor, filters: { showClosed: true } }))).toEqual(mismatch);
    expect(await domainErrorOf(read({ sort: 'manual', cursor, filters: { q: 'a' } }))).toEqual(mismatch);
    expect(await domainErrorOf(read({ sort: 'manual', cursor, filters: { taskTypes: ['bug'] } }))).toEqual(mismatch);
  });

  it('[core:cursor-from-other-query] a cursor of another list is a validation error on cursor, even though the list exists', async () => {
    const cursor = await firstCursor();
    const other = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Another list' });

    expect(await domainErrorOf(listTasks(testDb.db, fx.ctx, { listId: other.list.id, cursor }))).toEqual(mismatch);
  });

  it('[core:cursor-from-other-query] a tampered or made-up cursor is a validation error on cursor', async () => {
    const cursor = await firstCursor();
    const forged = Buffer.from(JSON.stringify({ v: 1, h: 'x', k: { s: 'manual' } }), 'utf8').toString('base64url');

    for (const wrong of ['garbage', `${cursor}x`, cursor.slice(1), Buffer.from('[]').toString('base64url')]) {
      expect(await domainErrorOf(read({ cursor: wrong })), wrong).toEqual(invalid);
    }
    expect(await domainErrorOf(read({ cursor: forged }))).toEqual(mismatch);
  });

  it('[core:cursor-from-other-query] a cursor key with a value Postgres would refuse (impossible date, NUL) is a validation error, never a database error', async () => {
    const cursor = await firstCursor({ sort: 'due' });
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof decoded !== 'object' || decoded === null || !('k' in decoded) || typeof decoded.k !== 'object') {
      throw new Error('unexpected cursor');
    }
    for (const patch of [{ dv: '2026-13-45' }, { tp: 'a\u0000b' }, { si: 'not-uuid' }]) {
      const tampered = Buffer.from(JSON.stringify({ ...decoded, k: { ...decoded.k, ...patch } }), 'utf8').toString('base64url');
      expect(await domainErrorOf(read({ sort: 'due', cursor: tampered })), JSON.stringify(patch)).toEqual(invalid);
    }
  });
});
