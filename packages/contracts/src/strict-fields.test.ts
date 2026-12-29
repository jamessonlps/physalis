import { describe, expect, it } from 'vitest';
import { ActivityEntry, TaskOutput, TaskSearchResult, TaskSummary } from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const OTHER = '019a0000-0000-7000-8000-000000001101';

const TASK = {
  id: ID,
  workspaceId: ID,
  ref: 'TASK-1',
  title: 'Review it',
  descriptionMd: '',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  authorActorId: ID,
  updatedByActorId: ID,
  createdAt: '2026-11-06T12:00:00.000Z',
  updatedAt: '2026-11-06T12:00:00.000Z',
  archivedAt: null,
};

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
  assigneeActorId: OTHER,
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

const HIT = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review it',
  listId: ID,
  statusId: ID,
  parentTaskId: null,
  statusGroup: 'active',
  priority: 'high',
  taskType: 'bug',
  startDate: null,
  dueDate: '2026-11-07',
  assigneeActorId: OTHER,
  estimateMinutes: 30,
  revision: 2,
  updatedByActorId: ID,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 3, closed: 1 },
  tags: [{ id: ID, name: 'backend', color: 'blue' }],
  checklist: { total: 2, closed: 1 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
  score: 0.5,
  snippet: null,
};

const ENTRY = {
  id: ID,
  operation: 'update_task',
  revision: 2,
  createdAt: '2026-11-07T12:00:00.000Z',
  actor: { id: ID, kind: 'agent', name: 'Claude' },
  session: null,
  changes: [],
  detail: null,
};

function without<Shape extends object>(value: Shape, key: keyof Shape): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([name]) => name !== key));
}

describe('[contracts:required-fields] updatedByActorId and session no longer have a default', () => {
  it('[contracts:required-fields] TaskOutput, TaskSummary and the search result refuse a missing updatedByActorId and accept null', () => {
    for (const [schema, value] of [
      [TaskOutput, TASK],
      [TaskSummary, SUMMARY],
      [TaskSearchResult, HIT],
    ] as const) {
      expect(schema.safeParse(without(value, 'updatedByActorId')).success).toBe(false);
      expect(schema.safeParse({ ...value, updatedByActorId: undefined }).success).toBe(false);
      expect(schema.parse({ ...value, updatedByActorId: null }).updatedByActorId).toBeNull();
      expect(schema.parse(value).updatedByActorId).toBe(ID);
    }
  });

  it('[contracts:required-fields] the history entry refuses a missing session and accepts null or the session', () => {
    expect(ActivityEntry.safeParse(without(ENTRY, 'session')).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...ENTRY, session: undefined }).success).toBe(false);
    expect(ActivityEntry.parse(ENTRY).session).toBeNull();
    expect(ActivityEntry.parse({ ...ENTRY, session: { id: OTHER, name: 'Import' } }).session).toEqual({ id: OTHER, name: 'Import' });
  });
});

describe('[contracts:full-search] the search result carries the task summary', () => {
  it('[contracts:full-search] the server result requires each summary field, without the position', () => {
    expect(TaskSearchResult.parse(HIT)).toEqual(HIT);
    for (const field of ['statusGroup', 'priority', 'taskType', 'startDate', 'dueDate', 'assigneeActorId', 'estimateMinutes', 'revision', 'updatedAt', 'subtasks', 'tags', 'checklist'] as const) {
      expect(TaskSearchResult.safeParse(without(HIT, field)).success, field).toBe(false);
    }
    expect('position' in TaskSearchResult.parse({ ...HIT, position: 'a0' })).toBe(false);
  });
});
