import { describe, expect, it } from 'vitest';

import type { CustomFieldDef, FilterCondition, FilterGroup, Status, Tag, TaskSummary } from '#lib/domain';
import {
  addChild,
  countConditions,
  describeFilter,
  filterOperators,
  matchesFilter,
  newCondition,
  newGroup,
  removeNode,
  sameFilter,
  updateNode,
  type FilterContext,
} from '#lib/filter';

const doing: Status = { id: 's-doing', name: 'In progress', group: 'active' };
const done: Status = { id: 's-done', name: 'Done', group: 'closed' };
const backend: Tag = { id: 't-backend', name: 'Backend', color: 'blue' };
const agent = { id: 'codex', name: 'Codex', kind: 'agent' } as const;
const you = { id: 'eu', name: 'John', kind: 'human', isCurrentUser: true } as const;

const dropdown: CustomFieldDef = {
  id: 'area',
  name: 'Area',
  type: 'dropdown',
  options: [{ id: 'api', label: 'API', color: 'teal' }],
  listIds: [],
};

const context: FilterContext = { statuses: [doing, done], assignees: [you, agent], tags: [backend], fields: [dropdown] };

function task(patch: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 't1',
    ref: 'TASK-1',
    title: 'Tune hybrid search',
    status: doing,
    priority: 'high',
    type: 'task',
    startDate: null,
    dueDate: '2026-10-20',
    estimateMinutes: 90,
    subtasks: { total: 0, closed: 0 },
    tags: [backend],
    checklist: { total: 0, closed: 0 },
    fields: { area: 'api' },
    assignee: null,
    blockedBy: 0,
    blocking: 0,
    updatedBy: you,
    updatedAt: '2026-10-27T10:00:00-03:00',
    revision: 1,
    ...patch,
  };
}

function cond(patch: Partial<FilterCondition>): FilterCondition {
  return { ...newCondition('priority', []), ...patch };
}

describe('matchesFilter', () => {
  const today = '2026-10-27';

  it('an "E" group requires all the conditions', () => {
    const group = newGroup('and', [cond({ field: 'priority', operator: 'in', value: ['high'] }), cond({ field: 'type', operator: 'in', value: ['bug'] })]);
    expect(matchesFilter(group, task(), today)).toBe(false);
    expect(matchesFilter(group, task({ type: 'bug' }), today)).toBe(true);
  });

  it('an "OR" group accepts any condition', () => {
    const group = newGroup('or', [cond({ field: 'priority', operator: 'in', value: ['urgent'] }), cond({ field: 'tag', operator: 'in', value: ['t-backend'] })]);
    expect(matchesFilter(group, task(), today)).toBe(true);
    expect(matchesFilter(group, task({ tags: [] }), today)).toBe(false);
  });

  it('nested groups combine "AND" and "OR"', () => {
    const group = newGroup('and', [
      cond({ field: 'status-group', operator: 'not-in', value: ['closed'] }),
      newGroup('or', [cond({ field: 'assignee', operator: 'empty', value: null }), cond({ field: 'blocked', operator: 'yes', value: null })]),
    ]);
    expect(matchesFilter(group, task(), today)).toBe(true);
    expect(matchesFilter(group, task({ assignee: agent }), today)).toBe(false);
    expect(matchesFilter(group, task({ assignee: agent, blockedBy: 1 }), today)).toBe(true);
    expect(matchesFilter(group, task({ status: done }), today)).toBe(false);
  });

  it('overdue only considers open tasks', () => {
    const group = newGroup('and', [cond({ field: 'due', operator: 'overdue', value: null })]);
    expect(matchesFilter(group, task(), today)).toBe(true);
    expect(matchesFilter(group, task({ status: done }), today)).toBe(false);
  });

  it('dates, estimate and text', () => {
    expect(matchesFilter(newGroup('and', [cond({ field: 'due', operator: 'before', value: '2026-10-25' })]), task(), today)).toBe(true);
    expect(matchesFilter(newGroup('and', [cond({ field: 'estimate', operator: 'gt', value: 60 })]), task(), today)).toBe(true);
    expect(matchesFilter(newGroup('and', [cond({ field: 'title', operator: 'contains', value: 'HYBRID' })]), task(), today)).toBe(true);
    expect(matchesFilter(newGroup('and', [cond({ field: 'title', operator: 'not-contains', value: 'search' })]), task(), today)).toBe(false);
  });

  it('custom dropdown field', () => {
    const group = newGroup('and', [cond({ field: 'field:area', operator: 'in', value: ['api'] })]);
    expect(matchesFilter(group, task(), today, [dropdown])).toBe(true);
    expect(matchesFilter(group, task({ fields: {} }), today, [dropdown])).toBe(false);
  });

  it('an incomplete condition does not filter', () => {
    const group = newGroup('and', [cond({ field: 'priority', operator: 'in', value: [] })]);
    expect(matchesFilter(group, task(), today)).toBe(true);
    expect(countConditions(group)).toBe(0);
  });
});

describe('describeFilter', () => {
  it('summarizes with "and", "or" and parentheses in the inner groups', () => {
    const group = newGroup('and', [
      cond({ field: 'priority', operator: 'in', value: ['urgent', 'high'] }),
      newGroup('or', [cond({ field: 'assignee', operator: 'empty', value: null }), cond({ field: 'tag', operator: 'in', value: ['t-backend'] })]),
    ]);
    expect(describeFilter(group, context)).toBe(
      'Priority is Urgent or High and (Assignee is empty or Tag includes Backend)',
    );
  });

  it('uses "nor" in the negations and writes dates in the English format', () => {
    const group = newGroup('and', [
      cond({ field: 'type', operator: 'not-in', value: ['bug', 'milestone'] }),
      cond({ field: 'due', operator: 'before', value: '2026-11-05' }),
    ]);
    expect(describeFilter(group, context)).toBe('Type is not Bug or Milestone and Due date is before Nov 5, 2026');
  });

  it('returns null with no complete condition', () => {
    expect(describeFilter(newGroup('and', []), context)).toBeNull();
  });
});

describe('editing the tree', () => {
  it('adds, updates and removes nodes by id', () => {
    const inner = newGroup('or');
    const leaf = cond({ field: 'type', operator: 'in', value: ['bug'] });
    let root: FilterGroup = newGroup('and', [inner]);
    root = addChild(root, inner.id, leaf);
    expect(countConditions(root)).toBe(1);
    root = updateNode(root, leaf.id, (node) => (node.kind === 'condition' ? { ...node, value: ['task'] } : node));
    expect(describeFilter(root, context)).toBe('Type is Task');
    root = removeNode(root, leaf.id);
    expect(countConditions(root)).toBe(0);
  });

  it('compares filters without looking at ids', () => {
    const a = newGroup('and', [cond({ field: 'type', operator: 'in', value: ['bug'] })]);
    const b = newGroup('and', [cond({ field: 'type', operator: 'in', value: ['bug'] })]);
    expect(sameFilter(a, b)).toBe(true);
    expect(sameFilter(a, null)).toBe(false);
  });

  it('operators follow the field type', () => {
    expect(filterOperators('blocked', [])).toEqual(['yes', 'no']);
    expect(filterOperators('due', [])).toContain('overdue');
    expect(filterOperators('start', [])).not.toContain('overdue');
    expect(filterOperators('priority', [])).toEqual(['in', 'not-in']);
  });
});
