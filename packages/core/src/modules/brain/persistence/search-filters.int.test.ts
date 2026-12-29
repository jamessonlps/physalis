import type { SearchTasksInput, SearchTasksPage } from '@physalis/contracts';
import { items } from '@physalis/db';
import { createCoreFixture, createList, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
  a = await createCoreFixture(testDb.db, 'Filters workspace A');
  b = await createCoreFixture(testDb.db, 'Filters workspace B');
});

const key = () => randomUUID();

async function create(fx: CoreFixture, title: string, extra: { listId?: string; statusId?: string } = {}) {
  return (await core.createTask(fx.ctx, { listId: extra.listId ?? fx.listId, title, ...(extra.statusId === undefined ? {} : { statusId: extra.statusId }) }, key())).response;
}

async function touchedAt(taskId: string, instant: string): Promise<void> {
  await testDb.db.update(items).set({ updatedAt: sql`${instant}::timestamptz` }).where(eq(items.id, taskId));
}

async function secondList(fx: CoreFixture, name: string) {
  return createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name, position: 'a1' });
}

const titlesOf = (page: SearchTasksPage): string[] => page.items.map((item) => item.title).sort();

async function allPages(fx: CoreFixture, input: SearchTasksInput): Promise<SearchTasksPage[]> {
  const pages: SearchTasksPage[] = [];
  let cursor: string | null = null;
  do {
    const page: SearchTasksPage = await core.searchTasks(fx.ctx, { ...input, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return pages;
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

describe('[core:search-filter-list] list filter', () => {
  it('[core:search-filter-list] a list returns only its tasks, several lists add up, and without the filter all of them come back', async () => {
    const other = await secondList(a, 'Another list');
    await create(a, 'Spreadsheet of the home');
    await create(a, 'Spreadsheet of the car', { listId: other.list.id });
    await create(a, 'Spreadsheet of the trip', { listId: other.list.id });

    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'spreadsheet', listIds: [a.listId] }))).toEqual(['Spreadsheet of the home']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'spreadsheet', listIds: [other.list.id] }))).toEqual(['Spreadsheet of the car', 'Spreadsheet of the trip']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'spreadsheet', listIds: [other.list.id, a.listId, a.listId] }))).toHaveLength(3);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'spreadsheet' }))).toHaveLength(3);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'spreadsheet', listIds: [] }))).toHaveLength(3);
  });

  it('[core:search-filter-list] the exact ref stays first inside the filtered list, and outside it does not show up', async () => {
    const other = await secondList(a, 'Another list');
    const first = await create(a, 'Review contract');
    await create(a, 'Contract cited in another list', { listId: other.list.id });

    const inFirst = await core.searchTasks(a.ctx, { q: first.ref, listIds: [a.listId] });
    const inOther = await core.searchTasks(a.ctx, { q: first.ref, listIds: [other.list.id] });

    expect(inFirst.items.map((item) => item.ref)).toEqual([first.ref]);
    expect(inOther.items.map((item) => item.ref)).toEqual([]);
  });
});

describe('[core:search-filter-status] status group filter', () => {
  it('[core:search-filter-status] each group returns only the tasks with its status; several groups add up', async () => {
    await create(a, 'Note pending', { statusId: a.statusIds.notStarted });
    await create(a, 'Note in progress', { statusId: a.statusIds.active });
    await create(a, 'Note done', { statusId: a.statusIds.closed });

    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'note', statusGroups: ['not_started'] }))).toEqual(['Note pending']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'note', statusGroups: ['active'] }))).toEqual(['Note in progress']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'note', statusGroups: ['closed'] }))).toEqual(['Note done']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'note', statusGroups: ['closed', 'not_started'] }))).toEqual(['Note done', 'Note pending']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'note' }))).toHaveLength(3);
  });

  it('[core:search-filter-status] the result carries the group the filter asked for', async () => {
    await create(a, 'Task active', { statusId: a.statusIds.active });

    const page = await core.searchTasks(a.ctx, { q: 'active', statusGroups: ['active'] });

    expect(page.items.map((item) => item.statusGroup)).toEqual(['active']);
  });
});

describe('[core:search-filter-period] filter by last-change period', () => {
  async function dated() {
    const old = await create(a, 'Old report');
    const edge = await create(a, 'Edge report');
    const recent = await create(a, 'Recent report');
    await touchedAt(old.id, '2026-11-01T12:00:00.000000Z');
    await touchedAt(edge.id, '2026-11-05T03:00:00.000000Z');
    await touchedAt(recent.id, '2026-11-09T12:00:00.000000Z');
  }

  it('[core:search-filter-period] only the start, only the end, or both: the start is inclusive', async () => {
    await dated();

    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'report', updatedFrom: '2026-11-05T03:00:00.000Z' }))).toEqual(['Edge report', 'Recent report']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'report', updatedFrom: '2026-11-05T03:00:00.001Z' }))).toEqual(['Recent report']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'report', updatedTo: '2026-11-05T03:00:00.000Z' }))).toEqual(['Edge report', 'Old report']);
    expect(titlesOf(await core.searchTasks(a.ctx, { q: 'report', updatedFrom: '2026-11-02T00:00:00Z', updatedTo: '2026-11-08T00:00:00Z' }))).toEqual(['Edge report']);
  });

  it('[core:search-filter-period] the end is inclusive down to the millisecond, even with the microseconds the database stores', async () => {
    const task = await create(a, 'Report of the end of the day');
    await touchedAt(task.id, '2026-11-10T02:59:59.999999Z');
    const next = await create(a, 'Report of the next day');
    await touchedAt(next.id, '2026-11-10T03:00:00.000000Z');

    const day = await core.searchTasks(a.ctx, { q: 'report', updatedFrom: '2026-11-09T03:00:00.000Z', updatedTo: '2026-11-10T02:59:59.999Z' });

    expect(titlesOf(day)).toEqual(['Report of the end of the day']);
  });

  it('[core:search-filter-period] the filters combine with AND: list, status and period together', async () => {
    const other = await secondList(a, 'Another list');
    const hit = await create(a, 'Right plan', { statusId: a.statusIds.active });
    const wrongList = await create(a, 'Plan in another list', { listId: other.list.id, statusId: other.active.id });
    const wrongStatus = await create(a, 'Plan with the wrong status', { statusId: a.statusIds.closed });
    const wrongDate = await create(a, 'Plan of another date', { statusId: a.statusIds.active });
    for (const task of [hit, wrongList, wrongStatus]) await touchedAt(task.id, '2026-11-09T12:00:00.000000Z');
    await touchedAt(wrongDate.id, '2026-10-01T12:00:00.000000Z');

    const page = await core.searchTasks(a.ctx, {
      q: 'plan',
      listIds: [a.listId],
      statusGroups: ['active'],
      updatedFrom: '2026-11-09T00:00:00Z',
      updatedTo: '2026-11-10T00:00:00Z',
    });

    expect(titlesOf(page)).toEqual(['Right plan']);
  });

  it('[core:search-filter-period] an inverted period is refused as a validation error in updatedTo', async () => {
    const error = await domainErrorOf(core.searchTasks(a.ctx, { q: 'a', updatedFrom: '2026-11-10T00:00:00Z', updatedTo: '2026-11-09T00:00:00Z' }));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['updatedTo'], code: 'custom' }] });
  });
});

describe('[core:search-filter-cursor] pagination with filters', () => {
  it('[core:search-filter-cursor] the pages with filters together are the whole filtered result, in the same order, without repeating or skipping, for any page size', async () => {
    const other = await secondList(a, 'Another list');
    const kept: string[] = [];
    for (let n = 1; n <= 7; n += 1) {
      const repeated = 'trip '.repeat(n);
      const task = await create(a, `Shopping ${repeated}`, { statusId: n % 2 === 0 ? a.statusIds.active : a.statusIds.closed });
      await touchedAt(task.id, '2026-11-09T12:00:00.000000Z');
      kept.push(task.ref);
    }
    await create(a, 'Shopping trip out of the list', { listId: other.list.id, statusId: other.active.id });
    await create(a, 'Shopping trip without status', { statusId: a.statusIds.notStarted });
    const stale = await create(a, 'Old shopping trip', { statusId: a.statusIds.active });
    await touchedAt(stale.id, '2026-10-01T12:00:00.000000Z');
    const filters: SearchTasksInput = {
      q: 'trip',
      listIds: [a.listId],
      statusGroups: ['active', 'closed'],
      updatedFrom: '2026-11-09T00:00:00Z',
      updatedTo: '2026-11-10T00:00:00Z',
    };

    const whole = await core.searchTasks(a.ctx, { ...filters, limit: 50 });
    expect(whole.items.map((item) => item.ref).sort()).toEqual([...kept].sort());
    expect(whole.nextCursor).toBeNull();
    for (const limit of [1, 2, 3, 6, 7]) {
      const pages = await allPages(a, { ...filters, limit });
      expect(pages.flatMap((page) => page.items.map((item) => item.ref)), `limit ${String(limit)}`).toEqual(whole.items.map((item) => item.ref));
      expect(pages.slice(0, -1).every((page) => page.items.length === limit)).toBe(true);
    }
  });

  it('[core:search-filter-cursor] the cursor of a query with filters is not valid for other filters or for none, and vice versa', async () => {
    for (let n = 1; n <= 3; n += 1) await create(a, `Task test ${String(n)}`, { statusId: a.statusIds.active });
    const filtered = await core.searchTasks(a.ctx, { q: 'test', limit: 1, statusGroups: ['active'] });
    const plain = await core.searchTasks(a.ctx, { q: 'test', limit: 1 });
    const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };

    expect(filtered.nextCursor).not.toBeNull();
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'test', limit: 1, cursor: filtered.nextCursor }))).toEqual(mismatch);
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'test', limit: 1, statusGroups: ['closed'], cursor: filtered.nextCursor }))).toEqual(mismatch);
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'test', limit: 1, statusGroups: ['active'], listIds: [a.listId], cursor: filtered.nextCursor }))).toEqual(mismatch);
    expect(await domainErrorOf(core.searchTasks(a.ctx, { q: 'test', limit: 1, statusGroups: ['active'], cursor: plain.nextCursor }))).toEqual(mismatch);
    const same = await core.searchTasks(a.ctx, { q: 'test', limit: 1, statusGroups: ['active', 'active'], cursor: filtered.nextCursor });
    expect(same.items).toHaveLength(1);
  });
});

describe('[core:search-filter-other-workspace] lists from another workspace', () => {
  it('[core:search-filter-other-workspace] filtering by a list from another workspace, alone or together with one of yours, is not_found (list), the same as a list that does not exist', async () => {
    await create(a, 'Secret of the home');
    await create(b, 'Secret of the other workspace');

    const foreign = await domainErrorOf(core.searchTasks(a.ctx, { q: 'secret', listIds: [b.listId] }));
    const mixed = await domainErrorOf(core.searchTasks(a.ctx, { q: 'secret', listIds: [a.listId, b.listId] }));
    const missing = await domainErrorOf(core.searchTasks(a.ctx, { q: 'secret', listIds: [randomUUID()] }));

    expect(foreign).toEqual({ kind: 'not_found', resource: 'list' });
    expect(mixed).toEqual(foreign);
    expect(missing).toEqual(foreign);
  });

  it('[core:search-filter-other-workspace] with the list from your own workspace, nothing from the other shows up, even with the same term, the same group and the same period', async () => {
    const mine = await create(a, 'Secret of the home', { statusId: a.statusIds.active });
    const theirs = await create(b, 'Secret of the other workspace', { statusId: b.statusIds.active });
    await touchedAt(mine.id, '2026-11-09T12:00:00.000000Z');
    await touchedAt(theirs.id, '2026-11-09T12:00:00.000000Z');

    const page = await core.searchTasks(a.ctx, {
      q: 'secret',
      listIds: [a.listId],
      statusGroups: ['active'],
      updatedFrom: '2026-11-09T00:00:00Z',
      updatedTo: '2026-11-10T00:00:00Z',
    });

    expect(page.items.map((item) => item.ref)).toEqual([mine.ref]);
  });
});
