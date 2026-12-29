import { describe, expect, it } from 'vitest';
import { FAVORITE_OPERATIONS, FavoriteKind, FavoriteWriteResponse, ListFavoritesOutput } from './index.ts';

const LIST = '019a0000-0000-7000-8000-000000002001';
const TASK = '019a0000-0000-7000-8000-000000003001';
const WHEN = '2026-11-16T12:00:00.000Z';

describe('favorites contracts', () => {
  it('[contracts:favorites] both operations exist and the target is a list or a task', () => {
    expect(FAVORITE_OPERATIONS).toEqual(['set_favorite', 'unset_favorite']);
    expect(FavoriteKind.options).toEqual(['list', 'task']);
    expect(FavoriteKind.safeParse('doc').success).toBe(false);
  });

  it('[contracts:favorites] the read accepts lists and tasks and refuses the wrong format', () => {
    const ok = { lists: [{ listId: LIST, favoritedAt: WHEN }], tasks: [{ taskId: TASK, ref: 'TASK-7', title: 'Review it', favoritedAt: WHEN }] };
    expect(ListFavoritesOutput.parse(ok)).toEqual(ok);
    expect(ListFavoritesOutput.parse({ lists: [], tasks: [] })).toEqual({ lists: [], tasks: [] });
    expect(ListFavoritesOutput.safeParse({ lists: [] }).success).toBe(false);
    expect(ListFavoritesOutput.safeParse({ lists: [{ listId: 'x', favoritedAt: WHEN }], tasks: [] }).success).toBe(false);
    expect(ListFavoritesOutput.safeParse({ lists: [{ listId: LIST, favoritedAt: 'yesterday' }], tasks: [] }).success).toBe(false);
    expect(ListFavoritesOutput.safeParse({ lists: [], tasks: [{ taskId: TASK, ref: 'TASK-0', title: 'a', favoritedAt: WHEN }] }).success).toBe(false);
    expect(ListFavoritesOutput.safeParse({ lists: [], tasks: [{ taskId: TASK, ref: 'TASK-1', favoritedAt: WHEN }] }).success).toBe(false);
  });

  it('[contracts:favorites] the write response carries the target and the state', () => {
    expect(FavoriteWriteResponse.parse({ kind: 'task', id: TASK, favorite: true })).toEqual({ kind: 'task', id: TASK, favorite: true });
    expect(FavoriteWriteResponse.parse({ kind: 'list', id: LIST, favorite: false }).favorite).toBe(false);
    expect(FavoriteWriteResponse.safeParse({ kind: 'space', id: LIST, favorite: true }).success).toBe(false);
    expect(FavoriteWriteResponse.safeParse({ kind: 'list', id: 'x', favorite: true }).success).toBe(false);
    expect(FavoriteWriteResponse.safeParse({ kind: 'list', id: LIST }).success).toBe(false);
  });
});
