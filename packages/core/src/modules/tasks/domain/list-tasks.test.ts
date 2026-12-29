import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, type ListSort } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from '../../../shared/domain/index.ts';
import { ListCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listCursorKey, normalizeListTasksInput } from './list-tasks.ts';
import { escapeLike } from '../../../shared/domain/index.ts';

const LIST_ID = '019a0000-0000-7000-8000-000000001100';
const OTHER_LIST_ID = '019a0000-0000-7000-8000-000000001199';
const ACTOR_ID = '019a0000-0000-7000-8000-000000001002';
const STATUS_ID = '019a0000-0000-7000-8000-000000001101';
const TASK_ID = '019a0000-0000-7000-8000-000000001201';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

const validation = (path: string[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

describe('[core:list-filters-normalization] normalization of the list query', () => {
  it('[core:list-filters-normalization] with nothing beyond the list: manual order, page of 50, closed group out and no filter', () => {
    const query = normalizeListTasksInput({ listId: LIST_ID });

    expect(query).toMatchObject({
      listId: LIST_ID,
      sort: 'manual',
      limit: PAGE_LIMIT_DEFAULT,
      after: null,
      filters: { priorities: null, taskTypes: null, assigneeActorId: null, showClosed: false, search: null },
    });
  });

  it('[core:list-filters-normalization] escapes the LIKE wildcards (percent sign, underscore and backslash) in the title fragment', () => {
    expect(escapeLike('100%_done\\ok')).toBe('100\\%\\_done\\\\ok');
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { q: '50%_off\\' } }).filters.search).toEqual({
      exactRef: null,
      likeText: '50\\%\\_off\\\\',
    });
  });

  it('[core:list-filters-normalization] an empty q, one with only spaces, or a missing q is ignored and does not change the query', () => {
    const base = normalizeListTasksInput({ listId: LIST_ID });
    for (const q of ['', '   \t ', undefined]) {
      const query = normalizeListTasksInput({ listId: LIST_ID, filters: { q } });
      expect(query.filters.search).toBeNull();
      expect(query.queryHash).toBe(base.queryHash);
    }
  });

  it('[core:list-filters-normalization] q trims the edge spaces, goes to NFC and recognizes the ref in any case', () => {
    const decomposed = 'Café';
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { q: `  ${decomposed} ` } }).filters.search).toEqual({
      exactRef: null,
      likeText: 'Café',
    });
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { q: ' task-42 ' } }).filters.search).toEqual({
      exactRef: 'TASK-42',
      likeText: 'task-42',
    });
  });

  it('[core:list-filters-normalization] q with NUL is validation on filters.q, and so is a q beyond 200 characters', () => {
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, filters: { q: 'a\u0000b' } }))).toEqual(
      validation(['filters', 'q'], 'invalid_character'),
    );
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, filters: { q: 'a'.repeat(201) } }))).toEqual(
      validation(['filters', 'q'], 'too_big'),
    );
  });

  it('[core:list-filters-normalization] priorities and types come out without repetition and in a fixed order; an empty list does not filter', () => {
    const query = normalizeListTasksInput({
      listId: LIST_ID,
      filters: { priorities: ['none', 'urgent', 'none', 'high'], taskTypes: ['bug', 'task', 'bug'] },
    });

    expect(query.filters.priorities).toEqual(['urgent', 'high', 'none']);
    expect(query.filters.taskTypes).toEqual(['task', 'bug']);
    const empty = normalizeListTasksInput({ listId: LIST_ID, filters: { priorities: [], taskTypes: [] } });
    expect(empty.filters.priorities).toBeNull();
    expect(empty.filters.taskTypes).toBeNull();
  });

  it('[core:list-filters-normalization] assignee and showClosed pass through; a missing showClosed is false', () => {
    const query = normalizeListTasksInput({ listId: LIST_ID, filters: { assigneeActorId: ACTOR_ID, showClosed: true } });
    expect(query.filters).toMatchObject({ assigneeActorId: ACTOR_ID, showClosed: true });
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { assigneeActorId: null } }).filters.assigneeActorId).toBeNull();
  });

  it(`[core:list-filters-normalization] the limit goes from 1 to ${String(PAGE_LIMIT_MAX)}`, () => {
    expect(normalizeListTasksInput({ listId: LIST_ID, limit: 1 }).limit).toBe(1);
    expect(normalizeListTasksInput({ listId: LIST_ID, limit: PAGE_LIMIT_MAX }).limit).toBe(PAGE_LIMIT_MAX);
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, limit: 0 }))).toEqual(validation(['limit'], 'too_small'));
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, limit: PAGE_LIMIT_MAX + 1 }))).toEqual(
      validation(['limit'], 'too_big'),
    );
  });

  it('[core:list-filters-normalization] values outside the contract are validation on the field path', () => {
    expect(failureOf(() => normalizeListTasksInput({ listId: 'x' }))).toEqual(validation(['listId'], 'invalid_format'));
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, sort: 'alphabetical' }))).toEqual(validation(['sort'], 'invalid_value'));
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, filters: { priorities: ['low'] } }))).toEqual(
      validation(['filters', 'priorities', '0'], 'invalid_value'),
    );
  });

  it('[core:list-filters-normalization] equivalent requests have the same hash; a different list, ordering or filter changes the hash', () => {
    const base = normalizeListTasksInput({
      listId: LIST_ID,
      sort: 'due',
      filters: { priorities: ['high', 'urgent'], q: 'Café' },
    });
    const same = normalizeListTasksInput({
      listId: LIST_ID,
      sort: 'due',
      limit: 7,
      filters: { q: ' Café ', priorities: ['urgent', 'high', 'urgent'], showClosed: false },
    });
    expect(same.queryHash).toBe(base.queryHash);

    const variants = [
      { listId: OTHER_LIST_ID, sort: 'due', filters: { priorities: ['high', 'urgent'], q: 'Café' } },
      { listId: LIST_ID, sort: 'priority', filters: { priorities: ['high', 'urgent'], q: 'Café' } },
      { listId: LIST_ID, sort: 'due', filters: { priorities: ['high'], q: 'Café' } },
      { listId: LIST_ID, sort: 'due', filters: { priorities: ['high', 'urgent'], q: 'Cafe' } },
      { listId: LIST_ID, sort: 'due', filters: { priorities: ['high', 'urgent'], q: 'Café', showClosed: true } },
      { listId: LIST_ID, sort: 'due', filters: { priorities: ['high', 'urgent'], q: 'Café', taskTypes: ['bug'] } },
      { listId: LIST_ID, sort: 'due', filters: { priorities: ['high', 'urgent'], q: 'Café', assigneeActorId: ACTOR_ID } },
    ];
    const hashes = new Set([base.queryHash, ...variants.map((variant) => normalizeListTasksInput(variant).queryHash)]);
    expect(hashes.size).toBe(variants.length + 1);
  });
});

describe('[core:cursor] list cursor in the query', () => {
  it('[core:cursor] the cursor of one page is valid for the same query, even with another limit', () => {
    const first = normalizeListTasksInput({ listId: LIST_ID, sort: 'priority', filters: { q: 'a' } });
    const key = ListCursorKey.parse({ s: 'priority', g: 0, sp: 'a0', si: STATUS_ID, pr: 1, tp: 'a3', id: TASK_ID });
    const cursor = encodeCursor(first.queryHash, key);

    const next = normalizeListTasksInput({ listId: LIST_ID, sort: 'priority', filters: { q: 'a' }, cursor, limit: 5 });

    expect(next.after).toEqual(key);
  });

  it('[core:cursor] a null cursor (the nextCursor of the last page) is the same as no cursor', () => {
    expect(normalizeListTasksInput({ listId: LIST_ID, cursor: null }).after).toBeNull();
  });

  it('[core:cursor] a cursor from another list, another ordering or other filters is refused', () => {
    const origin = normalizeListTasksInput({ listId: LIST_ID, sort: 'manual' });
    const cursor = encodeCursor(
      origin.queryHash,
      ListCursorKey.parse({ s: 'manual', g: 0, sp: 'a0', si: STATUS_ID, tp: 'a0', id: TASK_ID }),
    );
    const mismatch = validation(['cursor'], 'cursor_query_mismatch');

    expect(failureOf(() => normalizeListTasksInput({ listId: OTHER_LIST_ID, sort: 'manual', cursor }))).toEqual(mismatch);
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, sort: 'due', cursor }))).toEqual(mismatch);
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, sort: 'manual', filters: { showClosed: true }, cursor }))).toEqual(
      mismatch,
    );
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, cursor: 'garbage' }))).toEqual(validation(['cursor'], 'invalid_cursor'));
  });

  it('[core:cursor] a key from another ordering with the right hash is refused, instead of comparing the wrong columns', () => {
    const origin = normalizeListTasksInput({ listId: LIST_ID, sort: 'due' });
    const cursor = encodeCursor(
      origin.queryHash,
      ListCursorKey.parse({ s: 'manual', g: 0, sp: 'a0', si: STATUS_ID, tp: 'a0', id: TASK_ID }),
    );

    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, sort: 'due', cursor }))).toEqual(
      validation(['cursor'], 'invalid_cursor'),
    );
  });

  it('[core:cursor] a cursor over 1000 characters is validation on cursor', () => {
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, cursor: 'a'.repeat(1_001) }))).toEqual(
      validation(['cursor'], 'too_big'),
    );
  });
});

describe('sort key of the last task', () => {
  const row = { g: 1, sp: 'a1', si: STATUS_ID, dn: 0, dv: '2026-11-20', pr: 2, tp: 'a5', id: TASK_ID };

  it('carries only the columns the ordering uses', () => {
    const expected: Record<ListSort, unknown> = {
      manual: { s: 'manual', g: 1, sp: 'a1', si: STATUS_ID, tp: 'a5', id: TASK_ID },
      due: { s: 'due', g: 1, sp: 'a1', si: STATUS_ID, dn: 0, dv: '2026-11-20', tp: 'a5', id: TASK_ID },
      priority: { s: 'priority', g: 1, sp: 'a1', si: STATUS_ID, pr: 2, tp: 'a5', id: TASK_ID },
    };
    for (const sort of ['manual', 'due', 'priority'] as const) {
      expect(listCursorKey(sort, row)).toEqual(expected[sort]);
    }
  });

  it('the cursor made from it comes back the same through the decoder', () => {
    const hash = 'c'.repeat(64);
    const key = listCursorKey('due', row);
    expect(decodeCursor(encodeCursor(hash, key), hash, ListCursorKey)).toEqual(key);
  });
});

describe('[core:tag-normalization] the list tag filter', () => {
  const TAG_A = '019a0000-0000-7000-8000-000000004001';
  const TAG_B = '019a0000-0000-7000-8000-000000004002';
  const TAG_C = '019a0000-0000-7000-8000-000000004003';

  it('[core:tag-normalization] the ids come out without repetition and in a fixed order; an empty or missing list does not filter', () => {
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { tagIds: [TAG_C, TAG_A, TAG_C, TAG_B] } }).filters.tagIds).toEqual([TAG_A, TAG_B, TAG_C]);
    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { tagIds: [] } }).filters.tagIds).toBeNull();
    expect(normalizeListTasksInput({ listId: LIST_ID }).filters.tagIds).toBeNull();
  });

  it('[core:tag-normalization] the same ids in another order (or repeated) give the same hash; another set, another hash; without a filter, another hash', () => {
    const hashOf = (tagIds?: string[]) => normalizeListTasksInput({ listId: LIST_ID, filters: tagIds === undefined ? {} : { tagIds } }).queryHash;

    expect(hashOf([TAG_A, TAG_B])).toBe(hashOf([TAG_B, TAG_A, TAG_B]));
    expect(hashOf([TAG_A, TAG_B])).not.toBe(hashOf([TAG_A]));
    expect(hashOf([TAG_A, TAG_B])).not.toBe(hashOf([TAG_A, TAG_C]));
    expect(hashOf([TAG_A])).not.toBe(hashOf());
    expect(hashOf([])).toBe(hashOf());
  });

  it('[core:tag-normalization] the cursor from another set of tags is refused, and the one from the same set in another order is valid', () => {
    const first = normalizeListTasksInput({ listId: LIST_ID, filters: { tagIds: [TAG_A, TAG_B] } });
    const key = ListCursorKey.parse({ s: 'manual', g: 0, sp: 'a0', si: STATUS_ID, tp: 'a0', id: TASK_ID });
    const cursor = encodeCursor(first.queryHash, key);

    expect(normalizeListTasksInput({ listId: LIST_ID, filters: { tagIds: [TAG_B, TAG_A] }, cursor }).after).toEqual(key);
    expect(failureOf(() => normalizeListTasksInput({ listId: LIST_ID, filters: { tagIds: [TAG_A] }, cursor }))).toEqual(
      validation(['cursor'], 'cursor_query_mismatch'),
    );
  });
});
