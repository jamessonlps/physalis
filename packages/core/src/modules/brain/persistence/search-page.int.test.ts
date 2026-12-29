import type { SearchTasksPage } from '@physalis/contracts';
import { items } from '@physalis/db';
import { createCoreFixture, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let a: CoreFixture;
let b: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  a = await createCoreFixture(testDb.db, 'Workspace A of the search');
  b = await createCoreFixture(testDb.db, 'Workspace B of the search');
});

const key = () => randomUUID();

async function create(fx: CoreFixture, title: string, descriptionMd = '') {
  return (await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd }, key())).response;
}

async function pagesOf(fx: CoreFixture, q: string, limit: number): Promise<SearchTasksPage[]> {
  const pages: SearchTasksPage[] = [];
  let cursor: string | null = null;
  do {
    const page: SearchTasksPage = await core.searchTasks(fx.ctx, { q, limit, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return pages;
}

const refsOf = (pages: readonly SearchTasksPage[]): string[] => pages.flatMap((page) => page.items.map((item) => item.ref));

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

describe('[core:search-paginated] paginated search by cursor', () => {
  it('[core:search-paginated] the pages together are the whole list, in the same order, without repeating or losing a task, for any page size', async () => {
    await create(a, 'Weekly meeting', 'Bring the printed budget');
    await create(a, 'Quarter budget', 'Spreadsheet');
    await create(a, 'Budget revised from the annual budget', '');
    await create(a, 'Suppliers', 'budget budget budget for the construction');
    await create(a, 'Shopping', 'Ask for a budget');
    await create(a, 'Budget for the construction', 'Review it');
    await create(a, 'Something else', 'Without the term');
    const all = await core.searchTasks(a.ctx, { q: 'budget', limit: 50 });

    expect(all.items).toHaveLength(6);
    expect(all.nextCursor).toBeNull();
    for (const limit of [1, 2, 3, 4, 5, 6, 7]) {
      const pages = await pagesOf(a, 'budget', limit);
      expect(refsOf(pages), `limit ${String(limit)}`).toEqual(all.items.map((item) => item.ref));
      expect(pages.slice(0, -1).every((page) => page.items.length === limit && page.nextCursor !== null)).toBe(true);
      expect(pages.at(-1)?.nextCursor).toBeNull();
    }
  });

  it('[core:search-paginated] a tie in rank is broken by the id, also between the pages', async () => {
    for (let index = 0; index < 7; index += 1) await create(a, 'Review contract with the supplier', '');
    const all = await core.searchTasks(a.ctx, { q: 'contract', limit: 50 });

    expect(new Set(all.items.map((item) => item.score)).size).toBe(1);
    const ids = all.items.map((item) => item.id);
    expect(ids).toEqual([...ids].sort());
    for (const limit of [1, 2, 3]) expect(refsOf(await pagesOf(a, 'contract', limit))).toEqual(all.items.map((item) => item.ref));
  });

  it('[core:search-paginated] the exact ref comes first even without matching the text, with a limit of one task per page, and it does not repeat on the following pages', async () => {
    for (let index = 0; index < 4; index += 1) await create(a, `See TASK-5 of the plan ${String(index)}`, 'TASK-5 TASK-5 TASK-5');
    const exact = await create(a, 'Shopping of the month', 'No relation');
    for (let index = 0; index < 2; index += 1) await create(a, `Check TASK-5 again ${String(index)}`, '');
    const all = await core.searchTasks(a.ctx, { q: 'TASK-5', limit: 50 });

    expect(exact.ref).toBe('TASK-5');
    expect(all.items[0]?.ref).toBe('TASK-5');
    expect(all.items).toHaveLength(7);
    const first = await core.searchTasks(a.ctx, { q: 'TASK-5', limit: 1 });
    expect(first.items.map((item) => item.ref)).toEqual(['TASK-5']);
    expect(first.nextCursor).not.toBeNull();
    for (const limit of [1, 2, 3]) {
      const refs = refsOf(await pagesOf(a, 'TASK-5', limit));
      expect(refs, `limit ${String(limit)}`).toEqual(all.items.map((item) => item.ref));
      expect(refs.filter((ref) => ref === 'TASK-5')).toHaveLength(1);
    }
  });

  it('[core:search-paginated] nextCursor is null when the page closes the list, also when the limit is exactly the total', async () => {
    for (let index = 0; index < 4; index += 1) await create(a, `Trip ${String(index)}`, '');

    expect((await core.searchTasks(a.ctx, { q: 'trip', limit: 4 })).nextCursor).toBeNull();
    expect((await core.searchTasks(a.ctx, { q: 'trip', limit: 3 })).nextCursor).not.toBeNull();
    expect((await core.searchTasks(a.ctx, { q: 'trip', limit: 50 })).nextCursor).toBeNull();
    expect(await core.searchTasks(a.ctx, { q: 'nonexistent' })).toEqual({ items: [], nextCursor: null });
  });

  it('[core:search-paginated] tasks created between the pages do not repeat, and do not make the existing ones get lost', async () => {
    const originals = [];
    for (let index = 0; index < 6; index += 1) originals.push((await create(a, `Monthly report ${String(index)}`, '')).ref);
    const first = await core.searchTasks(a.ctx, { q: 'report', limit: 3 });
    for (let index = 0; index < 3; index += 1) await create(a, `Monthly report new ${String(index)}`, 'report report');
    const rest = await core.searchTasks(a.ctx, { q: 'report', limit: 50, cursor: first.nextCursor });

    const seen: string[] = [...first.items, ...rest.items].map((item) => item.ref);
    expect(new Set(seen).size).toBe(seen.length);
    expect(originals.every((ref) => seen.includes(ref))).toBe(true);
  });

  it('[core:search-paginated] the cursor is opaque, valid only for the same term and the same workspace, and does not leak to another', async () => {
    for (let index = 0; index < 3; index += 1) await create(a, `Meeting ${String(index)}`, '');
    await create(b, 'Meeting of the other workspace', '');
    await create(b, 'Meeting of the other workspace 2', '');
    const first = await core.searchTasks(a.ctx, { q: 'meeting', limit: 1 });
    const cursor = first.nextCursor ?? '';

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(cursor, 'base64url').toString('utf8')).not.toContain('meeting');
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'other term', cursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'meeting', cursor: 'garbage' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
    const stolen = await core.searchTasks(b.ctx, { q: 'meeting', limit: 50, cursor });
    expect(stolen.items.every((item) => item.title.includes('other workspace'))).toBe(true);
  });

  it('[core:search-paginated] archived and deleted tasks do not get into any page', async () => {
    const keep = await create(a, 'Plan for the trip', '');
    const archived = await create(a, 'Plan for the old trip', '');
    const deleted = await create(a, 'Plan for the canceled trip', '');
    await create(a, 'Plan for the trip, the other one', '');
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));

    const refs = refsOf(await pagesOf(a, 'trip', 1));

    expect(refs).toHaveLength(2);
    expect(refs).toContain(keep.ref);
    expect(refs).not.toContain(archived.ref);
    expect(refs).not.toContain(deleted.ref);
  });
});

function without(value: object, omitted: readonly string[]) {
  return Object.fromEntries(Object.entries(value).filter(([name]) => !omitted.includes(name)));
}

describe('[core:search-with-fields] result with the task summary fields', () => {
  it('[core:search-with-fields] the result carries the same fields the list shows for the task, plus the rank and the snippet', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: a.agentActorId });
    const { response: parent } = await core.createTask(
      a.ctx,
      {
        listId: a.listId,
        title: 'Quarterly report',
        descriptionMd: 'Consolidate the report of all areas.',
        taskType: 'bug',
        priority: 'urgent',
        startDate: '2026-11-02',
        dueDate: '2026-11-20',
        assigneeActorId: a.actorId,
        estimateMinutes: 90,
      },
      key(),
    );
    await core.createTask(a.ctx, { listId: a.listId, title: 'Open Subtask', parentTaskId: parent.id }, key());
    await core.createTask(a.ctx, { listId: a.listId, title: 'Done Subtask', parentTaskId: parent.id, statusId: a.statusIds.closed }, key());
    await core.updateTask(agent.ctx, { taskId: parent.id, expectedRevision: 1, changes: { statusId: a.statusIds.active, estimateMinutes: 120 } }, key());

    const { items } = await core.searchTasks(a.ctx, { q: 'quarterly report' });
    const listed = await core.listTasks(a.ctx, { listId: a.listId, filters: { showClosed: true } });
    const listedParent = listed.items.find((item) => item.id === parent.id);
    const hit = items.find((item) => item.id === parent.id);

    expect(hit).toMatchObject({
      ref: parent.ref,
      title: 'Quarterly report',
      listId: a.listId,
      parentTaskId: null,
      statusId: a.statusIds.active,
      statusGroup: 'active',
      priority: 'urgent',
      taskType: 'bug',
      startDate: '2026-11-02',
      dueDate: '2026-11-20',
      assigneeActorId: a.actorId,
      estimateMinutes: 120,
      revision: 2,
      updatedByActorId: a.agentActorId,
      subtasks: { total: 2, closed: 1 },
    });
    expect(hit?.updatedAt).toBe(listedParent?.updatedAt);
    expect(hit?.score).toBeGreaterThan(0);
    expect(hit?.snippet).toEqual([
      { text: 'Consolidate the ', match: false },
      { text: 'report', match: true },
      { text: ' of all areas.', match: false },
    ]);
    expect(without(hit ?? {}, ['score', 'snippet'])).toEqual(without(listedParent ?? {}, ['position']));
  });

  it('[core:search-with-fields] a task without optional values gets null and the defaults; a subtask gets its parentTaskId; found only by title or by ref', async () => {
    const parent = await create(a, 'Office move');
    const { response: child } = await core.createTask(a.ctx, { listId: a.listId, title: 'Move of the boxes', parentTaskId: parent.id }, key());

    const byTitle = await core.searchTasks(a.ctx, { q: 'move' });
    const byRef = await core.searchTasks(a.ctx, { q: child.ref });

    const parentHit = byTitle.items.find((item) => item.id === parent.id);
    expect(parentHit).toMatchObject({
      parentTaskId: null,
      statusGroup: 'not_started',
      priority: null,
      taskType: 'task',
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      revision: 1,
      updatedByActorId: a.actorId,
      subtasks: { total: 1, closed: 0 },
      snippet: null,
    });
    expect(byTitle.items.find((item) => item.id === child.id)?.parentTaskId).toBe(parent.id);
    expect(byRef.items[0]).toMatchObject({ ref: child.ref, parentTaskId: parent.id, subtasks: { total: 0, closed: 0 } });
  });

  it('[core:search-with-fields] the result comes with all the summary fields required by the server contract, and the position is left out', async () => {
    await create(a, 'Review contract', 'contract with the supplier');

    const { items } = await core.searchTasks(a.ctx, { q: 'contract' });

    expect(Object.keys(items[0] ?? {}).sort()).toEqual(
      [
        'id', 'ref', 'title', 'listId', 'statusId', 'parentTaskId', 'statusGroup', 'priority', 'taskType', 'startDate', 'dueDate', 'assigneeActorId',
        'estimateMinutes', 'revision', 'updatedByActorId', 'updatedAt', 'subtasks', 'tags', 'checklist', 'fields', 'blockedBy', 'blocking', 'score', 'snippet',
      ].sort(),
    );
  });

  it('[core:search-with-fields] the task edited by the agent shows the new revision and the agent as the last one to change it', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: a.ctx, agentActorId: a.agentActorId });
    const edited = await create(a, 'Launch plan', '');
    await core.updateTask(agent.ctx, { taskId: edited.id, expectedRevision: 1, changes: { priority: 'high' } }, key());

    const hit = (await core.searchTasks(a.ctx, { q: 'launch' })).items[0];

    expect(hit).toMatchObject({ revision: 2, priority: 'high', updatedByActorId: a.agentActorId });
  });
});
