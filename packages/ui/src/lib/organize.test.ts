import { describe, expect, it } from 'vitest';

import type { CustomFieldDef, ListViewOptions, MoveSubject, Status, TaskSummary } from '#lib/domain';
import {
  bucketMovePatch,
  bucketTasks,
  changedSettings,
  copyName,
  defaultColumnsFor,
  defaultStatusMap,
  describeView,
  dragRule,
  groupByLabel,
  moveItem,
  movingStatuses,
  resolveColumns,
  sameOptions,
} from '#lib/organize';

const area: CustomFieldDef = {
  id: 'area',
  name: 'Area',
  type: 'dropdown',
  options: [
    { id: 'a-back', label: 'Backend', color: 'red' },
    { id: 'a-front', label: 'Frontend', color: 'purple' },
  ],
  listIds: ['l1'],
};
const effort: CustomFieldDef = { id: 'effort', name: 'Effort', type: 'number', options: [], listIds: ['l1'] };

const todo: Status = { id: 's-todo', name: 'To do', group: 'not-started' };
const doing: Status = { id: 's-doing', name: 'In progress', group: 'active' };
const done: Status = { id: 's-done', name: 'Done', group: 'closed' };

function task(id: string, partial: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id,
    ref: `TASK-${id}`,
    title: id,
    status: todo,
    priority: 'normal',
    type: 'task',
    startDate: null,
    dueDate: null,
    estimateMinutes: null,
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    assignee: null,
    blockedBy: 0,
    blocking: 0,
    updatedBy: { id: 'u', name: 'U', kind: 'human' },
    updatedAt: '2026-10-27T10:00:00-03:00',
    revision: 1,
    ...partial,
  };
}

const view: ListViewOptions = {
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};

const backendTag = { id: 't1', name: 'backend', color: 'blue' } as const;
const infraTag = { id: 't2', name: 'infra', color: 'purple' } as const;

const context = {
  tags: [backendTag, infraTag],
  fields: [area],
  people: [{ id: 'a1', name: 'Ana', kind: 'human' as const }],
  firstTagOnly: false,
};

describe('columns', () => {
  it('resolveColumns drops fields the list does not activate, repeats and unknown ids', () => {
    expect(resolveColumns(['priority', 'field:area', 'field:vanished', 'priority', 'field:effort'], [area])).toEqual([
      'priority',
      'field:area',
    ]);
  });

  it('defaultColumnsFor puts the fields before "Updated by"', () => {
    expect(defaultColumnsFor([area, effort])).toEqual(['priority', 'due', 'estimate', 'type', 'tags', 'field:area', 'field:effort', 'updated-by']);
  });

  it('moveItem reorders without losing items', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 0, 9)).toEqual(['a', 'b', 'c']);
  });
});

describe('grouping by field', () => {
  const tasks = [
    task('1', { type: 'bug', fields: { area: 'a-back' }, tags: [backendTag, infraTag] }),
    task('2', { assignee: context.people[0] ?? null, fields: { area: 'a-front' } }),
    task('3'),
  ];

  it('by dropdown creates a group per option and the group with no value', () => {
    const buckets = bucketTasks(tasks, 'field:area', context);
    expect(buckets.map((bucket) => [bucket.key, bucket.tasks.map((item) => item.id)])).toEqual([
      ['a-back', ['1']],
      ['a-front', ['2']],
      ['none', ['3']],
    ]);
  });

  it('by tag: in the list the task appears under each tag, on the board only under the first one', () => {
    const all = bucketTasks(tasks, 'tag', context);
    expect(all.find((bucket) => bucket.key === 't2')?.tasks.map((item) => item.id)).toEqual(['1']);
    const first = bucketTasks(tasks, 'tag', { ...context, firstTagOnly: true });
    expect(first.find((bucket) => bucket.key === 't2')?.tasks).toEqual([]);
    expect(first.find((bucket) => bucket.key === 'none')?.tasks.map((item) => item.id)).toEqual(['2', '3']);
  });

  it('by assignee separates those who have one from those who do not', () => {
    const buckets = bucketTasks(tasks, 'assignee', context);
    expect(buckets.find((bucket) => bucket.key === 'a1')?.tasks.map((item) => item.id)).toEqual(['2']);
    expect(buckets.find((bucket) => bucket.key === 'none')?.tasks.map((item) => item.id)).toEqual(['1', '3']);
  });

  it('the card dropped into a column becomes the grouping patch', () => {
    const base = task('1', { tags: [backendTag, infraTag] });
    const move = { taskId: '1', ref: 'TASK-1', fromKey: 't1', toKey: 'none', beforeId: null, afterId: null };
    expect(bucketMovePatch('type', base, { ...move, toKey: 'bug' })).toEqual({ type: 'bug' });
    expect(bucketMovePatch('assignee', base, { ...move, toKey: 'none' })).toEqual({ assigneeId: null });
    expect(bucketMovePatch('field:area', base, { ...move, toKey: 'a-front' })).toEqual({ fields: { area: 'a-front' } });
    expect(bucketMovePatch('field:area', base, move)).toEqual({ fields: { area: null } });
    expect(bucketMovePatch('tag', base, { ...move, fromKey: 't1', toKey: 't3' })).toEqual({ tagIds: ['t3', 't2'] });
    expect(bucketMovePatch('tag', base, move)).toEqual({ tagIds: ['t2'] });
    expect(bucketMovePatch('type', base, { ...move, toKey: 'nonexistent' })).toBeNull();
  });

  it('each grouping has its drag rule written down', () => {
    expect(dragRule('status', 'board', [area])).toBe('Dragging a card changes the status.');
    expect(dragRule('field:area', 'board', [area])).toContain('value of Area');
    expect(dragRule('status', 'list', [area])).toBe('Dragging only reorders within the group (Manual sort). To change groups, change the status on the row.');
    expect(dragRule('tag', 'list', [area])).toBe('To reorder, group by status. A task with more than one tag appears in each group.');
    for (const groupBy of ['priority', 'type', 'assignee', 'field:area'] as const) {
      expect(dragRule(groupBy, 'list', [area])).toBe('To reorder, group by status.');
    }
    expect(dragRule('priority', 'board', [area])).toBe('Dragging a card changes the priority.');
    expect(groupByLabel('field:area', [area])).toBe('Area');
  });
});

describe('views', () => {
  it('changedSettings lists what changed, in the order of the view', () => {
    const next: ListViewOptions = { ...view, groupBy: 'type', columns: ['priority'], query: ' abc ' };
    expect(changedSettings(view, next)).toEqual(['Grouping', 'Columns', 'Text filter']);
    expect(sameOptions(view, { ...view, query: '  ' })).toBe(true);
  });

  it('describeView shows everything the view stores', () => {
    const rows = describeView({ ...view, groupBy: 'field:area', priorities: ['urgent'] }, { kind: 'list', fields: [area], tags: [] });
    expect(rows.map((row) => row.label)).toEqual(['Group by', 'Sort by', 'Columns', 'Priority', 'Type', 'Tags', 'Closed tasks', 'Text', 'Advanced filter']);
    expect(rows[0]).toMatchObject({ value: 'Area', set: true });
    expect(rows.find((row) => row.label === 'Priority')?.value).toBe('Urgent');
    expect(rows.find((row) => row.label === 'Advanced filter')).toMatchObject({ value: 'No filter', set: false });
  });

  it('copyName numbers the copies', () => {
    expect(copyName('By area', ['By area'])).toBe('By area (copy)');
    expect(copyName('By area (copy)', ['By area', 'By area (copy)'])).toBe('By area (copy 2)');
  });
});

describe('move: status mapping by group', () => {
  const subjects: MoveSubject[] = [
    {
      ref: 'TASK-1',
      title: 'Parent',
      status: doing,
      subtasks: [
        { ref: 'TASK-2', title: 'Child', status: done },
        { ref: 'TASK-3', title: 'Other', status: doing },
      ],
    },
  ];

  it('counts the statuses of the tasks and subtasks, by group', () => {
    expect(movingStatuses(subjects).map((row) => [row.status.id, row.count])).toEqual([
      ['s-doing', 2],
      ['s-done', 1],
    ]);
  });

  it('suggests the same status or the first one of the same group, and leaves no suggestion when the group is missing', () => {
    const destination = {
      listId: 'l2',
      statuses: [
        { id: 'x-backlog', name: 'Backlog', group: 'not-started' as const },
        { id: 'x-doing', name: 'Doing', group: 'active' as const },
      ],
    };
    expect(defaultStatusMap(subjects, destination)).toEqual({ 's-doing': 'x-doing' });
    expect(defaultStatusMap(subjects, { listId: 'l1', statuses: [todo, doing, done] })).toEqual({ 's-doing': 's-doing', 's-done': 's-done' });
  });
});
