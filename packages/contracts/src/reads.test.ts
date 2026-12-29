import { describe, expect, it } from 'vitest';
import {
  ActivityEntry,
  ListActorsOutput,
  ListTaskActivityInput,
  ListTasksInput,
  ListTasksOutput,
  MY_WORK_GROUP_LIMIT,
  MyWorkOutput,
  PAGE_LIMIT_DEFAULT,
  STATUS_GROUPS,
  TaskSummary,
  TASK_PRIORITIES,
  PRIORITY_FILTER_VALUES,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';

const SUMMARY = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review it',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  statusGroup: 'active',
  priority: 'high',
  taskType: 'bug',
  startDate: null,
  dueDate: '2026-11-07',
  assigneeActorId: null,
  estimateMinutes: 30,
  position: 'a0',
  revision: 2,
  updatedByActorId: ID,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 3, closed: 1 },
  tags: [{ id: ID, name: 'backend', color: 'blue' }],
  checklist: { total: 2, closed: 1 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
};

describe('read contracts', () => {
  it('the list request only needs the list: manual order, a page of 50 and filters without the closed group', () => {
    expect(ListTasksInput.parse({ listId: ID })).toEqual({
      listId: ID,
      sort: 'manual',
      filters: { showClosed: false },
      limit: PAGE_LIMIT_DEFAULT,
    });
  });

  it('the filter priorities are the contract ones plus none', () => {
    expect(PRIORITY_FILTER_VALUES).toEqual([...TASK_PRIORITIES, 'none']);
  });

  it('the status group follows the order not started, active, closed', () => {
    expect(STATUS_GROUPS).toEqual(['not_started', 'active', 'closed']);
  });

  it('TaskSummary checks the output: no description, with the status group and the subtask count', () => {
    expect(TaskSummary.parse(SUMMARY)).toEqual(SUMMARY);
    expect(TaskSummary.safeParse({ ...SUMMARY, statusGroup: 'done' }).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, subtasks: { total: -1, closed: 0 } }).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, updatedAt: 'yesterday' }).success).toBe(false);
  });

  it('[contracts:last-changed-by] TaskSummary carries updatedByActorId (an actor or null) and refuses a value outside the format', () => {
    expect(TaskSummary.parse({ ...SUMMARY, updatedByActorId: null }).updatedByActorId).toBeNull();
    expect(TaskSummary.parse(SUMMARY).updatedByActorId).toBe(SUMMARY.updatedByActorId);
    expect(TaskSummary.safeParse({ ...SUMMARY, updatedByActorId: 'nobody' }).success).toBe(false);
  });

  it('the list page carries the items, the next cursor (or null) and the total', () => {
    expect(ListTasksOutput.parse({ items: [SUMMARY], nextCursor: null, total: 1 }).nextCursor).toBeNull();
    expect(ListTasksOutput.safeParse({ items: [], total: 0 }).success).toBe(false);
  });

  it('the history request starts without a cursor and with 50 items', () => {
    expect(ListTaskActivityInput.parse({})).toEqual({ limit: PAGE_LIMIT_DEFAULT });
  });

  it('the history entry stores operation, revision, actor and changes with text, number or empty values', () => {
    const entry = {
      id: ID,
      operation: 'update_task',
      revision: 2,
      createdAt: '2026-11-07T12:00:00.000Z',
      actor: { id: ID, kind: 'agent', name: 'Claude' },
      session: { id: ID, name: 'Import of the tasks' },
      changes: [
        { field: 'title', from: 'A', to: 'B' },
        { field: 'estimateMinutes', from: null, to: 15 },
      ],
      detail: null,
    };
    expect(ActivityEntry.parse(entry)).toEqual(entry);
    expect(ActivityEntry.safeParse({ ...entry, changes: [{ field: 'secret', from: null, to: null }] }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, changes: [{ field: 'title', from: true, to: null }] }).success).toBe(false);
  });

  it('[contracts:session-in-activity] the history entry carries the session (id and name) or null, and refuses an incomplete session', () => {
    const entry = {
      id: ID,
      operation: 'create_task',
      revision: 1,
      createdAt: '2026-11-07T12:00:00.000Z',
      actor: { id: ID, kind: 'user', name: 'Ana' },
      session: null,
      changes: [],
      detail: null,
    };
    expect(ActivityEntry.parse(entry).session).toBeNull();
    expect(ActivityEntry.parse({ ...entry, session: { id: ID, name: 'Import', extra: 1 } }).session).toEqual({ id: ID, name: 'Import' });
    expect(ActivityEntry.safeParse({ ...entry, session: { id: ID } }).success).toBe(false);
  });

  it('[contracts:my-work-week] "My work" has the week (Sunday to Saturday) and three groups, each with items and a total up to 200 tasks', () => {
    expect(MY_WORK_GROUP_LIMIT).toBe(200);
    const group = { items: [SUMMARY], total: 1 };
    const empty = { items: [], total: 0 };
    const output = { weekStart: '2026-11-22', weekEnd: '2026-11-28', overdue: group, week: empty, done: empty };
    expect(MyWorkOutput.parse(output)).toEqual(output);
    for (const missing of ['weekStart', 'weekEnd', 'overdue', 'week', 'done']) {
      const rest = Object.fromEntries(Object.entries(output).filter(([key]) => key !== missing));
      expect(MyWorkOutput.safeParse(rest).success, missing).toBe(false);
    }
    expect(MyWorkOutput.safeParse({ ...output, weekStart: '22/11/2026' }).success).toBe(false);
  });
});

describe('workspace actors', () => {
  it('the list carries the id, kind (person or agent) and name of each actor, and nothing else', () => {
    const items = [
      { id: ID, kind: 'user', name: 'Dev' },
      { id: ID, kind: 'agent', name: 'Claude Code' },
    ];

    expect(ListActorsOutput.parse({ items: [{ ...items[0], userId: ID }, items[1]] })).toEqual({ items });
    expect(ListActorsOutput.parse({ items: [] })).toEqual({ items: [] });
  });

  it('refuses an unknown kind, an id that is not a UUID, a missing name, and the list outside of items', () => {
    for (const invalid of [{ id: ID, kind: 'robot', name: 'X' }, { id: 'x', kind: 'user', name: 'X' }, { id: ID, kind: 'user' }]) {
      expect(ListActorsOutput.safeParse({ items: [invalid] }).success).toBe(false);
    }
    expect(ListActorsOutput.safeParse([{ id: ID, kind: 'user', name: 'X' }]).success).toBe(false);
  });
});
