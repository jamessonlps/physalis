import { ListId, PAGE_LIMIT_DEFAULT, SpaceId, type AgentRoot } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure, encodeCursor } from '../../../shared/domain/index.ts';
import { FindTasksCursorKey } from './cursor.ts';
import { findTasksCursorKey, normalizeFindTasksInput } from './find-tasks.ts';

const WORKSPACE_ROOT: readonly AgentRoot[] = [{ kind: 'workspace' }];
const TODAY = '2026-11-23';
const LIST_A = '019a0000-0000-7000-8000-00000000000a';
const LIST_B = '019a0000-0000-7000-8000-00000000000b';
const ACTOR_A = '019a0000-0000-7000-8000-0000000000a1';
const ACTOR_B = '019a0000-0000-7000-8000-0000000000a2';
const TASK_ID = '019a0000-0000-7000-8000-000000001201';

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused the request');
}

const validation = (path: string[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });
const normalize = (input: Record<string, unknown> = {}, roots: readonly AgentRoot[] = WORKSPACE_ROOT) => normalizeFindTasksInput({ today: TODAY, ...input }, roots);

describe('[core:find-tasks-normalize] normalization of the find_tasks query', () => {
  it('[core:find-tasks-normalize] with nothing but today: open tasks by due date, a page of 50, no filter and no cursor', () => {
    expect(normalize()).toMatchObject({
      listIds: null,
      statusGroups: null,
      includeClosed: false,
      assignees: null,
      priorities: null,
      tagIds: null,
      taskTypes: null,
      due: null,
      updatedFrom: null,
      updatedBefore: null,
      topLevelOnly: false,
      sort: 'due',
      limit: PAGE_LIMIT_DEFAULT,
      today: TODAY,
      after: null,
    });
  });

  it('[core:find-tasks-normalize] lists, actors, tags, types, priorities and groups come without repetition and in fixed order, and an empty list is no filter', () => {
    const query = normalize({
      listIds: [LIST_B, LIST_A, LIST_B],
      statusGroups: ['closed', 'not_started', 'closed'],
      assigneeActorIds: [ACTOR_B, null, ACTOR_A, ACTOR_B],
      priorities: ['none', 'urgent', 'none'],
      taskTypes: ['bug', 'task', 'bug'],
      tagIds: [LIST_B, LIST_A],
    });

    expect(query.listIds).toEqual([LIST_A, LIST_B]);
    expect(query.statusGroups).toEqual(['not_started', 'closed']);
    expect(query.assignees).toEqual({ actorIds: [ACTOR_A, ACTOR_B], none: true });
    expect(query.priorities).toEqual(['urgent', 'none']);
    expect(query.taskTypes).toEqual(['task', 'bug']);
    expect(query.tagIds).toEqual([LIST_A, LIST_B]);
    const empty = normalize({ listIds: [], statusGroups: [], assigneeActorIds: [], priorities: [], taskTypes: [], tagIds: [] });
    expect(empty).toMatchObject({ listIds: null, statusGroups: null, assignees: null, priorities: null, taskTypes: null, tagIds: null });
    expect(empty.queryHash).toBe(normalize().queryHash);
  });

  it('[core:find-tasks-normalize] "no assignee" alone is a filter with no actor, and the actors alone are a filter without it', () => {
    expect(normalize({ assigneeActorIds: [null] }).assignees).toEqual({ actorIds: [], none: true });
    expect(normalize({ assigneeActorIds: [ACTOR_A] }).assignees).toEqual({ actorIds: [ACTOR_A], none: false });
  });

  it('[core:find-tasks-normalize] due keeps only the conditions in force: false flags and an empty object are no filter', () => {
    expect(normalize({ due: {} }).due).toBeNull();
    expect(normalize({ due: { overdue: false, none: false } }).due).toBeNull();
    expect(normalize({ due: { overdue: true } }).due).toEqual({ from: null, to: null, overdue: true, none: false });
    expect(normalize({ due: { from: '2026-11-23', to: '2026-11-29' } }).due).toEqual({ from: '2026-11-23', to: '2026-11-29', overdue: false, none: false });
    expect(normalize({ due: { none: true } }).due).toEqual({ from: null, to: null, overdue: false, none: true });
    expect(normalize({ due: { overdue: false } }).queryHash).toBe(normalize().queryHash);
  });

  it('[core:find-tasks-normalize] the period of the last change goes to canonical instants, and its end is exclusive one millisecond later', () => {
    const query = normalize({ updatedFrom: '2026-11-22T00:00:00Z', updatedTo: '2026-11-22T23:59:59.999Z' });

    expect(query.updatedFrom).toBe('2026-11-22T00:00:00.000Z');
    expect(query.updatedBefore).toBe('2026-11-23T00:00:00.000Z');
    expect(normalize({ updatedFrom: '2026-11-22T00:00:00.000Z' }).queryHash).toBe(normalize({ updatedFrom: '2026-11-22T00:00:00Z' }).queryHash);
  });

  it('[core:find-tasks-normalize] the closed group stays out unless asked: includeClosed, or the groups named, which settle it alone', () => {
    expect(normalize().includeClosed).toBe(false);
    expect(normalize({ includeClosed: true })).toMatchObject({ includeClosed: true, statusGroups: null });
    expect(normalize({ includeClosed: true, statusGroups: ['active'] })).toMatchObject({ includeClosed: false, statusGroups: ['active'] });
    expect(normalize({ includeClosed: true, statusGroups: ['active'] }).queryHash).toBe(normalize({ statusGroups: ['active'] }).queryHash);
  });

  it('[core:find-tasks-normalize] equivalent requests give the same hash; another filter, order, places of the connection or "today with overdue" gives another; the page size does not count', () => {
    const base = normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'] }).queryHash;

    expect(normalize({ listIds: [LIST_B, LIST_A], priorities: ['urgent', 'high'] }).queryHash).toBe(base);
    expect(normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'], limit: 3 }).queryHash).toBe(base);
    const others = [
      normalize({ listIds: [LIST_A], priorities: ['high', 'urgent'] }),
      normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'], sort: 'priority' }),
      normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'], topLevelOnly: true }),
      normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'] }, [{ kind: 'space', id: SpaceId.parse(LIST_A) }]),
      normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'] }, [{ kind: 'space', id: SpaceId.parse(LIST_B) }]),
      normalize({ listIds: [LIST_A, LIST_B], priorities: ['high', 'urgent'] }, [{ kind: 'space', id: SpaceId.parse(LIST_A) }, { kind: 'space', id: SpaceId.parse(LIST_B) }]),
    ].map((query) => query.queryHash);
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
    expect(normalize({ today: '2026-11-24' }).queryHash).toBe(normalize().queryHash);
    expect(normalize({ due: { overdue: true } }).queryHash).not.toBe(normalize({ due: { overdue: true }, today: '2026-11-24' }).queryHash);
  });

  it('[core:find-tasks-normalize] a cursor of the same query is read back; one from another query, or one that is not ours, is validation on cursor', () => {
    const query = normalize({ sort: 'due' });
    const key = { s: 'due', dn: 0, dv: '2026-11-20', pr: 1, id: TASK_ID } as const;
    const cursor = encodeCursor(query.queryHash, key);

    expect(normalize({ sort: 'due', cursor }).after).toEqual(key);
    expect(normalize({ sort: 'due', cursor, limit: 7 }).after).toEqual(key);
    expect(failureOf(() => normalize({ sort: 'due', cursor, priorities: ['high'] }))).toEqual(validation(['cursor'], 'cursor_query_mismatch'));
    expect(failureOf(() => normalize({ sort: 'updated', cursor }))).toEqual(validation(['cursor'], 'cursor_query_mismatch'));
    expect(failureOf(() => normalize({ cursor }, [{ kind: 'list', id: ListId.parse(LIST_A) }]))).toEqual(validation(['cursor'], 'cursor_query_mismatch'));
    expect(failureOf(() => normalize({ cursor: 'not-a-cursor' }))).toEqual(validation(['cursor'], 'invalid_cursor'));
    expect(failureOf(() => normalize({ cursor: encodeCursor(query.queryHash, { s: 'due', id: 'x' }) }))).toEqual(validation(['cursor'], 'invalid_cursor'));
  });

  it('[core:find-tasks-normalize] refuses what the contract refuses, with the path: no today, due.none with another condition, a reversed period', () => {
    expect(failureOf(() => normalizeFindTasksInput({}, WORKSPACE_ROOT))).toEqual(validation(['today'], 'invalid_type'));
    expect(failureOf(() => normalize({ due: { none: true, overdue: true } }))).toEqual(validation(['due', 'none'], 'custom'));
    expect(failureOf(() => normalize({ updatedFrom: '2026-11-23T00:00:00.000Z', updatedTo: '2026-11-22T00:00:00.000Z' }))).toEqual(validation(['updatedTo'], 'custom'));
  });
});

describe('[core:find-tasks-normalize] the cursor key of a row', () => {
  const row = { id: TASK_ID, dn: 1, dv: '0001-01-01', pr: 3, uc: '2026-11-22T10:00:00.123456Z', cc: '2026-11-20T09:00:00.000001Z' };

  it('[core:find-tasks-normalize] each order keeps the whole key of its own order: due date and priority, priority and due date, or the instant', () => {
    expect(findTasksCursorKey('due', row)).toEqual({ s: 'due', dn: 1, dv: '0001-01-01', pr: 3, id: TASK_ID });
    expect(findTasksCursorKey('priority', row)).toEqual({ s: 'priority', pr: 3, dn: 1, dv: '0001-01-01', id: TASK_ID });
    expect(findTasksCursorKey('updated', row)).toEqual({ s: 'updated', c: '2026-11-22T10:00:00.123456Z', id: TASK_ID });
    expect(findTasksCursorKey('created', row)).toEqual({ s: 'created', c: '2026-11-20T09:00:00.000001Z', id: TASK_ID });
  });

  it('[core:find-tasks-normalize] the key schema refuses a key with a missing part or a part of another order', () => {
    expect(FindTasksCursorKey.safeParse({ s: 'due', dn: 0, dv: '2026-11-20', id: TASK_ID }).success).toBe(false);
    expect(FindTasksCursorKey.safeParse({ s: 'updated', c: '2026-11-22T10:00:00Z', id: TASK_ID }).success).toBe(false);
    expect(FindTasksCursorKey.safeParse({ s: 'created', c: '2026-11-22T10:00:00.123456Z', id: TASK_ID, pr: 1 }).success).toBe(false);
  });
});
