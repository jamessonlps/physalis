import type { FindTasksOutput } from '@physalis/contracts';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findTasks } from './find-tasks.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ReadScope } from '../../../shared/domain/index.ts';

const WORKSPACE: ReadScope = { roots: [{ kind: 'workspace' }], hideLocalOnly: true };

let testDb: TestDb;
let fx: CoreFixture;
const task: Record<string, string> = {};

beforeAll(async () => {
  testDb = await openTestDb();
  fx = await createCoreFixture(testDb.db, 'Workspace of today of find_tasks');
  const make = async (key: string, extra: Partial<Parameters<typeof createTaskViaCore>[1]>) => {
    task[key] = (await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: `Task ${key}`, ...extra })).id;
  };
  await make('T', { dueDate: '2026-11-20', statusId: fx.statusIds.active });
  await make('U', { dueDate: '2026-11-21', statusId: fx.statusIds.notStarted });
  await make('V', { dueDate: '2026-11-22', statusId: fx.statusIds.active });
  await make('W', { dueDate: '2026-11-10', statusId: fx.statusIds.closed });
  await make('X', { statusId: fx.statusIds.active });
});

afterAll(async () => {
  await testDb.dispose();
});

const find = (today: string, input: Record<string, unknown> = {}): Promise<FindTasksOutput> => findTasks(testDb.db, fx.ctx, { today, limit: 100, ...input }, WORKSPACE);
const keysOf = (page: FindTasksOutput): string[] => page.items.map((item) => Object.entries(task).find(([, id]) => id === item.id)?.[0] ?? '?');

describe('[core:find-tasks-today] overdue depends on the today the caller sends', () => {
  it('[core:find-tasks-today] the same task is overdue with one today and is not with the day before it', async () => {
    expect(keysOf(await find('2026-11-20', { due: { overdue: true } }))).toEqual([]);
    expect(keysOf(await find('2026-11-21', { due: { overdue: true } }))).toEqual(['T']);
    expect(keysOf(await find('2026-11-22', { due: { overdue: true } }))).toEqual(['T', 'U']);
    expect(keysOf(await find('2026-11-23', { due: { overdue: true } }))).toEqual(['T', 'U', 'V']);
  });

  it('[core:find-tasks-today] a task due on the today itself is not overdue, and the total follows the today', async () => {
    const page = await find('2026-11-22', { due: { overdue: true } });

    expect(keysOf(page)).not.toContain('V');
    expect(page.total).toBe(2);
    expect((await find('2026-11-23', { due: { overdue: true } })).total).toBe(3);
  });

  it('[core:find-tasks-today] a closed task is never overdue, and neither is one with no due date, however far the today goes', async () => {
    for (const today of ['2026-11-11', '2026-12-31', '2030-01-01']) {
      const keys = keysOf(await find(today, { due: { overdue: true }, includeClosed: true }));
      expect(keys, today).not.toContain('W');
      expect(keys, today).not.toContain('X');
    }
    expect(keysOf(await find('2026-12-31', { due: { overdue: true }, statusGroups: ['closed'] }))).toEqual([]);
  });

  it('[core:find-tasks-today] without overdue the today changes nothing: a due range and a plain query give the same page for any day', async () => {
    const days = ['2026-01-01', '2026-11-22', '2030-01-01'];

    for (const today of days) {
      expect(keysOf(await find(today, { due: { from: '2026-11-21', to: '2026-11-22' } })), today).toEqual(['U', 'V']);
      expect(keysOf(await find(today)), today).toEqual(['T', 'U', 'V', 'X']);
    }
  });

  it('[core:find-tasks-today] a today that is not a date is validation on today', async () => {
    for (const today of ['23/11/2026', '2026-13-01', '']) {
      await expect(find(today, { due: { overdue: true } }), today).rejects.toMatchObject({ error: { kind: 'validation', issues: [{ path: ['today'] }] } });
    }
  });
});

describe('[core:find-tasks-today] the cursor and the today', () => {
  it('[core:find-tasks-today] with overdue, a cursor only works on the same today: another day is another query', async () => {
    const first = await find('2026-11-23', { due: { overdue: true }, limit: 2 });
    const failureOf = async (today: string) => {
      try {
        await find(today, { due: { overdue: true }, limit: 2, cursor: first.nextCursor });
      } catch (error) {
        return error instanceof DomainFailure ? error.error : error;
      }
      return null;
    };

    expect(keysOf(first)).toEqual(['T', 'U']);
    expect(keysOf(await find('2026-11-23', { due: { overdue: true }, limit: 2, cursor: first.nextCursor }))).toEqual(['V']);
    expect(await failureOf('2026-11-24')).toEqual({ kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] });
  });

  it('[core:find-tasks-today] without overdue, a cursor goes on working when the day turns between two pages', async () => {
    const first = await find('2026-11-23', { limit: 2 });
    const second = await find('2026-11-24', { limit: 2, cursor: first.nextCursor });

    expect(keysOf(first)).toEqual(['T', 'U']);
    expect(keysOf(second)).toEqual(['V', 'X']);
  });
});
