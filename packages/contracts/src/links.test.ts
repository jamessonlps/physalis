import { describe, expect, it } from 'vitest';
import {
  ActivityEntry,
  CreateTaskLinkInput,
  DeleteTaskLinkResponse,
  LINK_CANDIDATES_MAX,
  LinkCandidatesInput,
  LinkCandidatesOutput,
  TASK_LINKS_MAX,
  TaskLink,
  TaskLinkRelation,
  TaskLinksOutput,
  TaskSearchResult,
  TaskSummary,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const OTHER = '019a0000-0000-7000-8000-000000001101';
const LINK = '019a0000-0000-7000-8000-000000009901';

const LINKED = { id: OTHER, ref: 'TASK-2', title: 'Other', listId: ID, statusId: ID, statusGroup: 'active' };

const SUMMARY = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review it',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  statusGroup: 'active',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: null,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 0, closed: 0 },
  fields: {},
  blockedBy: 2,
  blocking: 1,
};
const without = (value: Record<string, unknown>, field: string) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
const SEARCH_RESULT = { ...without(SUMMARY, 'position'), score: 0.5, snippet: null };

describe('links between tasks contracts', () => {
  it('[contracts:dependencies] TaskLinkRelation, TaskLink and TaskLinksOutput', () => {
    expect(TaskLinkRelation.options).toEqual(['blocked_by', 'blocks', 'related']);
    expect(TaskLinkRelation.safeParse('blocked-by').success).toBe(false);
    expect(TaskLink.parse({ id: LINK, relation: 'blocks', task: LINKED }).task.ref).toBe('TASK-2');
    expect(TaskLink.safeParse({ id: 'x', relation: 'blocks', task: LINKED }).success).toBe(false);
    expect(TaskLink.safeParse({ id: LINK, relation: 'blocks', task: { ...LINKED, ref: 'DOC-1' } }).success).toBe(false);
    const output = TaskLinksOutput.parse({ taskId: ID, items: [{ id: LINK, relation: 'related', task: LINKED }] });
    expect(output.items).toHaveLength(1);
    expect(TaskLinksOutput.safeParse({ items: [] }).success).toBe(false);
    const tooMany = Array.from({ length: TASK_LINKS_MAX + 1 }, () => ({ id: LINK, relation: 'related', task: LINKED }));
    expect(TaskLinksOutput.safeParse({ taskId: ID, items: tooMany }).success).toBe(false);
    expect(DeleteTaskLinkResponse.parse({ id: LINK })).toEqual({ id: LINK });
  });

  it('[contracts:dependencies] CreateTaskLinkInput accepts only the id of the other task and a known relation', () => {
    expect(CreateTaskLinkInput.parse({ relation: 'blocked_by', otherTaskId: OTHER })).toEqual({ relation: 'blocked_by', otherTaskId: OTHER });
    expect(CreateTaskLinkInput.safeParse({ relation: 'blocked_by', otherTaskId: 'TASK-2' }).success).toBe(false);
    expect(CreateTaskLinkInput.safeParse({ relation: 'duplicates', otherTaskId: OTHER }).success).toBe(false);
    expect(CreateTaskLinkInput.safeParse({ relation: 'blocks' }).success).toBe(false);
  });

  it('[contracts:dependencies] the candidates have a limit of 1 to 500 (default 100) and a term of 1 to 200 characters', () => {
    expect(LinkCandidatesInput.parse({})).toEqual({ limit: 100 });
    expect(LinkCandidatesInput.parse({ q: 'invoice', limit: LINK_CANDIDATES_MAX })).toEqual({ q: 'invoice', limit: LINK_CANDIDATES_MAX });
    expect(LinkCandidatesInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(LinkCandidatesInput.safeParse({ limit: LINK_CANDIDATES_MAX + 1 }).success).toBe(false);
    expect(LinkCandidatesInput.safeParse({ q: '' }).success).toBe(false);
    expect(LinkCandidatesInput.safeParse({ q: 'a'.repeat(201) }).success).toBe(false);
    expect(LinkCandidatesOutput.parse({ items: [LINKED] }).items).toEqual([LINKED]);
  });

  it('[contracts:dependencies] blockedBy and blocking are required in the summary and in the search, integers and never negative', () => {
    expect(TaskSummary.parse(SUMMARY)).toMatchObject({ blockedBy: 2, blocking: 1 });
    expect(TaskSummary.safeParse(without(SUMMARY, 'blockedBy')).success).toBe(false);
    expect(TaskSummary.safeParse(without(SUMMARY, 'blocking')).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, blocking: -1 }).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, blockedBy: 1.5 }).success).toBe(false);
    expect(TaskSearchResult.parse(SEARCH_RESULT)).toMatchObject({ blockedBy: 2, blocking: 1 });
    expect(TaskSearchResult.safeParse(without(SEARCH_RESULT, 'blockedBy')).success).toBe(false);
    expect(TaskSearchResult.safeParse(without(SEARCH_RESULT, 'blocking')).success).toBe(false);
  });

  it('[contracts:dependencies] the activity detail has the link variant with the relation and the ref of the other task', () => {
    const entry = {
      id: LINK,
      operation: 'add_link',
      revision: null,
      createdAt: '2026-11-07T12:00:00.000Z',
      actor: { id: ID, kind: 'user', name: 'Ana' },
      session: null,
      changes: [],
    };
    const detail = { kind: 'link', linkId: LINK, relation: 'blocked_by', otherKind: 'task', ref: 'TASK-2' };
    expect(ActivityEntry.parse({ ...entry, detail }).detail).toEqual(detail);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...detail, relation: 'duplicates' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...detail, ref: 'x' } }).success).toBe(false);
  });
});

describe('[contracts:link-activity-other-kind] the link detail of the history names the kind of the other end', () => {
  const entry = {
    id: LINK,
    operation: 'add_link',
    revision: null,
    createdAt: '2026-12-10T12:00:00.000Z',
    actor: { id: ID, kind: 'user', name: 'Ana' },
    session: null,
    changes: [],
  };

  it('[contracts:link-activity-other-kind] otherKind is required', () => {
    expect(ActivityEntry.safeParse({ ...entry, detail: { kind: 'link', linkId: LINK, relation: 'related', ref: 'TASK-2' } }).success).toBe(false);
  });

  it('[contracts:link-activity-other-kind] a DocRef only with doc, a TaskRef only with task', () => {
    const doc = { kind: 'link', linkId: LINK, relation: 'related', otherKind: 'doc', ref: 'DOC-4' };
    const task = { kind: 'link', linkId: LINK, relation: 'related', otherKind: 'task', ref: 'TASK-2' };
    expect(ActivityEntry.parse({ ...entry, detail: doc }).detail).toEqual(doc);
    expect(ActivityEntry.parse({ ...entry, detail: task }).detail).toEqual(task);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...task, ref: 'DOC-4' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...doc, ref: 'TASK-2' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...doc, otherKind: 'file' } }).success).toBe(false);
  });
});
