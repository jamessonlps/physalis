import { it, expect, describe } from 'vitest';
import { TaskFieldValues, TaskSearchResult, ListTaskActivityOutput, TaskSummary as ApiTaskSummary, TaskOutput, HierarchyOutput } from '@physalis/contracts';

import { toFieldChanges } from '../endpoints/task-fields';
import { fieldValueText, fieldPhrase } from '../presenters/activity';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toSearchResult } from './search';
import { toFieldData } from './task-fields';
import { toTaskSummary, toTaskView, toActivityEntries, type TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000b01';
const FIELD_NUMBER = '00000000-0000-4000-8000-000000000b02';
const FIELD_DATE = '00000000-0000-4000-8000-000000000b03';
const FIELD_LEVEL = '00000000-0000-4000-8000-000000000b04';
const OPTION_HIGH = '00000000-0000-4000-8000-000000000c01';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 1,
          statuses: [{ id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true }],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory([{ id: ME, kind: 'user', name: 'John Doe' }], ME) };

function summary(overrides: Record<string, unknown> = {}) {
  return ApiTaskSummary.parse({
    id: TASK,
    ref: 'TASK-7',
    title: 'Paint the living room',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    statusGroup: 'not_started',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a0',
    revision: 5,
    updatedByActorId: ME,
    updatedAt: '2026-11-08T14:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ME,
    updatedByActorId: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

const VALUES = { [FIELD_TEXT]: 'Acme', [FIELD_NUMBER]: 12.5, [FIELD_DATE]: '2026-11-16', [FIELD_LEVEL]: OPTION_HIGH };

describe('[web-api:field-values] task field values client', () => {

  it('[web-api:field-values] the conversion: null and empty text clear, the rest goes as it is; the API values become the screen map', () => {
    expect(toFieldChanges({ a: null, b: '', c: ' ', d: 0, e: 'x' })).toEqual([
      { fieldId: 'a', value: null },
      { fieldId: 'b', value: null },
      { fieldId: 'c', value: ' ' },
      { fieldId: 'd', value: 0 },
      { fieldId: 'e', value: 'x' },
    ]);
    expect(toFieldData(TaskFieldValues.parse(VALUES))).toEqual(VALUES);
    expect(toFieldData(TaskFieldValues.parse({}))).toEqual({});
  });
});

describe('[web-api:summary-with-fields] the summary, the search and the detail map fields', () => {
  it('[web-api:summary-with-fields] the list summary carries text, number, date and the dropdown option id, and {} without a value', () => {
    expect(toTaskSummary(summary({ fields: VALUES }), CONTEXT).fields).toEqual(VALUES);
    expect(toTaskSummary(summary(), CONTEXT).fields).toEqual({});
  });

  it('[web-api:summary-with-fields] the search maps the fields of each result', () => {
    const hit = (id: string, fields: Record<string, unknown>) =>
      TaskSearchResult.parse({ ...Object.fromEntries(Object.entries(summary({ id, fields })).filter(([key]) => key !== 'position')), score: 1, snippet: null });
    const [withValues, without] = [hit(TASK, VALUES), hit('00000000-0000-4000-8000-000000000102', {})].map((item) => toSearchResult(item, CONTEXT, ['lexical']));

    expect(withValues?.task.fields).toEqual(VALUES);
    expect(without?.task.fields).toEqual({});
  });

  it('[web-api:summary-with-fields] the detail carries the values read from the fields route, and the subtasks those of their own summary', () => {
    const view = toTaskView(
      { task: task(), parent: null, subtasks: [summary({ id: '00000000-0000-4000-8000-000000000103', ref: 'TASK-8', fields: { [FIELD_TEXT]: 'from the child' } })], activity: [], tags: [], checklists: [], fieldValues: VALUES, links: [], recurrence: null },
      CONTEXT,
      ME,
    );

    expect(view?.detail.fields).toEqual(VALUES);
    expect(view?.detail.subtaskItems.map((item) => item.fields)).toEqual([{ [FIELD_TEXT]: 'from the child' }]);
    expect(toTaskView({ task: task(), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME)?.detail.fields).toEqual({});
  });
});

describe('[web-api:field-activity] the field values activity', () => {
  const entry = (id: string, detail: Record<string, unknown> | null, operation = 'set_field_value') => ({
    id,
    operation,
    revision: null,
    createdAt: '2026-11-08T14:00:00.000Z',
    actor: { id: ME, kind: 'user', name: 'John Doe' },
    session: null,
    changes: [],
    detail,
  });
  const field = (type: string, from: unknown, to: unknown, name = 'Effort') => ({ kind: 'field', fieldId: FIELD_NUMBER, name, type, from, to });

  it('[web-api:field-activity] "changed field X" with the readable value of each type and "empty"', () => {
    const items = ListTaskActivityOutput.parse({
      items: [
        entry('00000000-0000-4000-8000-000000000e01', field('number', null, 1234.5)),
        entry('00000000-0000-4000-8000-000000000e02', field('date', '2026-11-16', null, 'Delivery')),
        entry('00000000-0000-4000-8000-000000000e03', field('dropdown', 'Low', 'High', 'Level')),
        entry('00000000-0000-4000-8000-000000000e04', field('text', 'Acme', 'Globex', 'Client')),
      ],
      nextCursor: null,
    }).items;

    const entries = toActivityEntries(items, [], CONTEXT.actors, ME);

    expect(entries.map((item) => [item.action, item.from, item.to])).toEqual([
      ['changed field Client', 'Acme', 'Globex'],
      ['changed field Level', 'Low', 'High'],
      ['changed field Delivery', 'Nov 16, 2026', 'empty'],
      ['changed field Effort', 'empty', '1,234.5'],
    ]);
  });

  it('[web-api:field-activity] the sentence functions: type, empty, Brazilian date, Brazilian number and dropdown label', () => {
    expect(fieldValueText('text', null)).toBe('empty');
    expect(fieldValueText('date', '2027-01-31')).toBe('Jan 31, 2027');
    expect(fieldValueText('number', 0.5)).toBe('0.5');
    expect(fieldValueText('number', '7')).toBe('7');
    expect(fieldValueText('dropdown', 'High')).toBe('High');
    const detail = ListTaskActivityOutput.parse({ items: [entry('00000000-0000-4000-8000-000000000e05', field('dropdown', 'High', null, 'Level'))], nextCursor: null }).items[0]?.detail;
    if (detail?.kind !== 'field') throw new Error('the detail should be of field kind');
    expect(fieldPhrase(detail)).toEqual({ action: 'changed field Level', from: 'High', to: 'empty' });
  });

  it('[web-api:field-activity] the field operation without the detail falls back to the generic sentence, without breaking', () => {
    const items = ListTaskActivityOutput.parse({ items: [entry('00000000-0000-4000-8000-000000000e06', null)], nextCursor: null }).items;

    expect(toActivityEntries(items, [], CONTEXT.actors, ME).map((item) => item.action)).toEqual(['updated the task']);
  });
});
