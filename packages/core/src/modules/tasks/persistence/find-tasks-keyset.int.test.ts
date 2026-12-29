import type { FindTasksOutput } from '@physalis/contracts';
import { FolderId, SpaceId } from '@physalis/contracts';
import { items } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findTasks } from './find-tasks.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ReadScope } from '../../../shared/domain/index.ts';

const TODAY = '2026-11-23';
const WORKSPACE: ReadScope = { roots: [{ kind: 'workspace' }], hideLocalOnly: true };

interface Seeded {
  readonly id: string;
  readonly due: string | null;
  readonly priority: 'urgent' | 'high' | 'normal' | null;
  readonly updated: string;
  readonly created: string;
}

let testDb: TestDb;
let fx: CoreFixture;
const seeded: Seeded[] = [];

const PRIORITIES = ['urgent', 'high', 'normal', null] as const;
const RANK: Record<string, number> = { urgent: 0, high: 1, normal: 2 };
const rankOf = (priority: Seeded['priority']): number => (priority === null ? 3 : (RANK[priority] ?? 3));

async function seed(target: CoreFixture, count: number): Promise<Seeded[]> {
  const groups = [target.statusIds.notStarted, target.statusIds.active, target.statusIds.closed];
  const made: Seeded[] = [];
  for (let index = 0; index < count; index += 1) {
    const due = index % 4 === 0 ? null : `2026-11-${String(20 + (index % 3))}`;
    const priority = PRIORITIES[index % PRIORITIES.length] ?? null;
    const created = await createTaskViaCore(testDb.db, { ...target.ctx, listId: target.listId, title: `Task ${String(index)}`, statusId: groups[index % 3], dueDate: due, priority });
    const microsecond = index >= count - 2 ? index - (count - 2) : -1;
    const updated = microsecond < 0 ? `2026-11-${String(10 + (index % 3))}T10:00:00.000000Z` : `2026-11-20T10:00:00.12345${String(6 + microsecond)}Z`;
    const createdAt = microsecond < 0 ? `2026-10-${String(10 + (index % 2))}T09:00:00.000000Z` : `2026-10-20T09:00:00.00000${String(1 + microsecond)}Z`;
    await testDb.db.update(items).set({ updatedAt: sql`${updated}::timestamptz`, createdAt: sql`${createdAt}::timestamptz` }).where(eq(items.id, created.id));
    made.push({ id: created.id, due, priority, updated, created: createdAt });
  }
  return made;
}

beforeAll(async () => {
  testDb = await openTestDb();
  fx = await createCoreFixture(testDb.db, 'Workspace of the pagination of find_tasks');
  seeded.push(...(await seed(fx, 14)));
});

afterAll(async () => {
  await testDb.dispose();
});

function byText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

const EXPECTED: Record<'due' | 'priority' | 'updated' | 'created', (a: Seeded, b: Seeded) => number> = {
  due: (a, b) => Number(a.due === null) - Number(b.due === null) || byText(a.due ?? '', b.due ?? '') || rankOf(a.priority) - rankOf(b.priority) || byText(a.id, b.id),
  priority: (a, b) =>
    rankOf(a.priority) - rankOf(b.priority) || Number(a.due === null) - Number(b.due === null) || byText(a.due ?? '', b.due ?? '') || byText(a.id, b.id),
  updated: (a, b) => byText(b.updated, a.updated) || byText(b.id, a.id),
  created: (a, b) => byText(b.created, a.created) || byText(b.id, a.id),
};

const find = (input: Record<string, unknown> = {}, scope: ReadScope = WORKSPACE, context = fx.ctx): Promise<FindTasksOutput> =>
  findTasks(testDb.db, context, { today: TODAY, includeClosed: true, ...input }, scope);

async function walk(input: Record<string, unknown>, limit: number): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: FindTasksOutput = await find({ ...input, limit, cursor });
    expect(page.total).toBe(seeded.length);
    if (page.nextCursor !== null) expect(page.items).toHaveLength(limit);
    ids.push(...page.items.map((item) => item.id));
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor !== null && pages < 40);
  expect(cursor).toBeNull();
  return ids;
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused');
}

const mismatch = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };

describe('[core:find-tasks-keyset] the whole walk repeats nothing and skips nothing', () => {
  for (const sort of ['due', 'priority', 'updated', 'created'] as const) {
    it(`[core:find-tasks-keyset] sort ${sort}: pages of 1, 2, 3 and 5 give the order the sort promises, with the ties broken by id`, async () => {
      const expected = [...seeded].sort(EXPECTED[sort]).map((task) => task.id);

      expect((await find({ sort, limit: 100 })).items.map((item) => item.id)).toEqual(expected);
      for (const limit of [1, 2, 3, 5]) expect(await walk({ sort }, limit), `limit ${String(limit)}`).toEqual(expected);
    });
  }

  it('[core:find-tasks-keyset] the two instants a microsecond apart come in order and each once, with one task per page', async () => {
    const [older, newer] = [seeded[12], seeded[13]];
    const walked = await walk({ sort: 'updated' }, 1);

    expect(walked.indexOf(newer?.id ?? '')).toBe(walked.indexOf(older?.id ?? '') - 1);
    expect(new Set(walked).size).toBe(seeded.length);
  });

  it('[core:find-tasks-keyset] the page size may change between pages, and a filter keeps its own total across the pages', async () => {
    const first = await find({ sort: 'due', limit: 2, priorities: ['urgent', 'high'] });
    const second = await find({ sort: 'due', limit: 4, priorities: ['urgent', 'high'], cursor: first.nextCursor });
    const all = await find({ sort: 'due', limit: 100, priorities: ['urgent', 'high'] });

    expect([...first.items, ...second.items].map((item) => item.id)).toEqual(all.items.slice(0, 6).map((item) => item.id));
    expect(first.total).toBe(all.items.length);
    expect(second.total).toBe(all.items.length);
  });

  it('[core:find-tasks-keyset] tasks created between the pages neither repeat nor skip the ones that existed', async () => {
    const mine = await createCoreFixture(testDb.db, 'Workspace of the pagination with writing in the middle');
    const before = await seed(mine, 6);
    const expected = [...before].sort(EXPECTED.due).map((task) => task.id);
    const first = await findTasks(testDb.db, mine.ctx, { today: TODAY, includeClosed: true, limit: 3 }, WORKSPACE);
    const firstIds = first.items.map((item) => item.id);
    expect(firstIds).toEqual(expected.slice(0, 3));

    const early = await createTaskViaCore(testDb.db, { ...mine.ctx, listId: mine.listId, title: 'Entered before', dueDate: '2026-01-01' });
    const late = await createTaskViaCore(testDb.db, { ...mine.ctx, listId: mine.listId, title: 'Entered after', dueDate: '2026-12-31' });
    const second = await findTasks(testDb.db, mine.ctx, { today: TODAY, includeClosed: true, limit: 100, cursor: first.nextCursor }, WORKSPACE);
    const secondIds = second.items.map((item) => item.id);

    expect(secondIds).not.toContain(early.id);
    expect(secondIds.filter((id) => firstIds.includes(id))).toEqual([]);
    expect([...firstIds, ...secondIds.filter((id) => id !== late.id)]).toEqual(expected);
    expect(secondIds).toContain(late.id);
    expect(second.total).toBe(8);
  });
});

describe('[core:find-tasks-keyset] a cursor is tied to its filter and its order', () => {
  it('[core:find-tasks-keyset] a cursor with another filter, another order or another token root is validation on cursor', async () => {
    const first = await find({ sort: 'due', limit: 2, priorities: ['urgent'] });
    const cursor = first.nextCursor;
    expect(cursor).not.toBeNull();
    const asked = (input: Record<string, unknown>, scope: ReadScope = WORKSPACE) => find({ sort: 'due', limit: 2, priorities: ['urgent'], cursor, ...input }, scope);

    expect((await asked({})).items.length).toBeGreaterThan(0);
    expect(await failureOf(asked({ priorities: ['urgent', 'high'] }))).toEqual(mismatch);
    expect(await failureOf(asked({ priorities: undefined }))).toEqual(mismatch);
    expect(await failureOf(asked({ sort: 'priority' }))).toEqual(mismatch);
    expect(await failureOf(asked({ topLevelOnly: true }))).toEqual(mismatch);
    expect(await failureOf(asked({ includeClosed: false }))).toEqual(mismatch);
    expect(await failureOf(asked({ due: { none: true } }))).toEqual(mismatch);
    expect(await failureOf(asked({}, { roots: [{ kind: 'space', id: SpaceId.parse(fx.spaceId) }], hideLocalOnly: true }))).toEqual(mismatch);
    expect(await failureOf(asked({}, { roots: [{ kind: 'folder', id: FolderId.parse('019a0000-0000-7000-8000-00000000f001') }], hideLocalOnly: true }))).toEqual(mismatch);
  });

  it('[core:find-tasks-keyset] text that is not a cursor is validation on cursor with invalid_cursor', async () => {
    for (const cursor of ['x', 'not-a-cursor', Buffer.from('{"v":2}', 'utf8').toString('base64url')]) {
      expect(await failureOf(find({ cursor })), cursor).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    }
  });
});
