import { describe, expect, it } from 'vitest';
import { ListSessionWritesInput, ListSessionWritesOutput, PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, SESSION_WRITE_TARGET_KINDS, SearchTasksInput, SessionWrite } from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';

const TARGET = { kind: 'task', id: ID, ref: 'TASK-3', name: 'Review it', spaceId: ID, folderId: null, listId: ID };
const WRITE = {
  id: ID,
  operation: 'update_task',
  createdAt: '2026-11-07T12:00:00.000Z',
  target: TARGET,
  changes: [{ field: 'priority', from: null, to: 'high' }],
  move: null,
};

describe('[contracts:session-writes] contract of the writes of a session', () => {
  it('[contracts:session-writes] the request starts without a cursor and with the default page, and the limit goes from 1 to the maximum', () => {
    expect(ListSessionWritesInput.parse({})).toEqual({ limit: PAGE_LIMIT_DEFAULT });
    expect(ListSessionWritesInput.safeParse({ limit: PAGE_LIMIT_MAX }).success).toBe(true);
    expect(ListSessionWritesInput.safeParse({ limit: PAGE_LIMIT_MAX + 1 }).success).toBe(false);
    expect(ListSessionWritesInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListSessionWritesInput.safeParse({ cursor: '' }).success).toBe(false);
  });

  it('[contracts:session-writes] each write carries the activity, its operation, the instant, the target and the changes', () => {
    expect(SessionWrite.parse(WRITE)).toEqual(WRITE);
    expect(SessionWrite.safeParse({ ...WRITE, operation: 'rename_space', changes: [{ field: 'title', from: 'A', to: 'B' }] }).success).toBe(true);
    expect(SessionWrite.safeParse({ ...WRITE, operation: 'propose_plan' }).success).toBe(false);
    expect(SessionWrite.safeParse({ ...WRITE, operation: 'rename' }).success).toBe(false);
    expect(SessionWrite.safeParse({ ...WRITE, createdAt: 'yesterday' }).success).toBe(false);
    expect(SessionWrite.safeParse({ ...WRITE, target: { ...TARGET, kind: 'status' } }).success).toBe(false);
    expect(SessionWrite.safeParse({ ...WRITE, target: { ...TARGET, ref: 'task' } }).success).toBe(false);
    expect(SESSION_WRITE_TARGET_KINDS).toEqual(['space', 'folder', 'list', 'task', 'doc', 'tag']);
  });

  it('[contracts:session-writes] the page requires the nextCursor, text or null', () => {
    expect(ListSessionWritesOutput.parse({ items: [WRITE], nextCursor: null, totals: [] }).nextCursor).toBeNull();
    expect(ListSessionWritesOutput.parse({ items: [], nextCursor: 'abc', totals: [] }).nextCursor).toBe('abc');
    expect(ListSessionWritesOutput.safeParse({ items: [], totals: [] }).success).toBe(false);
  });

  it('[contracts:session-totals] totals is required, with one row per operation, a count from 1 up, and only operations that are writes of the session', () => {
    const page = { items: [], nextCursor: null };
    const totals = [
      { operation: 'create_task', count: 51 },
      { operation: 'update_task', count: 1 },
    ];

    expect(ListSessionWritesOutput.parse({ ...page, totals }).totals).toEqual(totals);
    expect(ListSessionWritesOutput.parse({ ...page, totals: [] }).totals).toEqual([]);
    expect(ListSessionWritesOutput.safeParse(page).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'create_task', count: 0 }] }).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'create_task', count: -2 }] }).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'create_task', count: 1.5 }] }).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'rename_space', count: 1 }, { operation: 'add_link', count: 2 }] }).success).toBe(true);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'propose_plan', count: 1 }] }).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'rename', count: 1 }] }).success).toBe(false);
    expect(ListSessionWritesOutput.safeParse({ ...page, totals: [{ operation: 'create_task' }] }).success).toBe(false);
  });

  it('[contracts:full-search] the search accepts an opaque cursor and refuses an empty one', () => {
    expect(SearchTasksInput.parse({ q: 'a', cursor: 'abc' }).cursor).toBe('abc');
    expect(SearchTasksInput.parse({ q: 'a', cursor: null }).cursor).toBeNull();
    expect(SearchTasksInput.parse({ q: 'a' }).cursor).toBeUndefined();
    expect(SearchTasksInput.safeParse({ q: 'a', cursor: '' }).success).toBe(false);
  });
});
