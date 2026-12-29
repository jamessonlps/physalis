import { it, expect, describe } from 'vitest';
import type { Recurrence } from '@physalis/ui';
import { ListTaskActivityOutput, TaskOutput, HierarchyOutput } from '@physalis/contracts';

import { toApiRecurrence } from '../endpoints/recurrence';
import { undoPhrase } from '../presenters/undo';
import { queryKeys } from '../query-keys/index';
import { recurrenceKeys, keysAffectedByRecurrenceWrite } from '../query-keys/recurrence';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toRecurrence } from './recurrence';
import { toTaskView, toActivityEntries } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '7c9e6679-7425-40de-944b-e07fc1f90ae8';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const ENTRY = '00000000-0000-4000-8000-000000000201';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: '00000000-0000-4000-8000-0000000000a1',
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 1,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DOING, name: 'Doing', color: 'blue', group: 'active', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const ACTORS = [{ id: ME, kind: 'user', name: 'John Doe' }] as const;
const CONTEXT = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory(ACTORS, ME) };

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Pay the electricity bill',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: DOING,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: '2026-11-20',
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

const WEEKLY: Recurrence = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' };
const API_WEEKLY = { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' };

describe('[web-api:recurrence] the repetition rule on the API', () => {
  it('[web-api:recurrence] converts each interface rule to the contract and back', () => {
    const pairs: [Recurrence, unknown][] = [
      [{ rule: { kind: 'daily' }, from: 'due' }, { rule: { kind: 'daily' }, from: 'due' }],
      [WEEKLY, API_WEEKLY],
      [{ rule: { kind: 'monthly' }, from: 'closed' }, { rule: { kind: 'monthly' }, from: 'closed' }],
      [{ rule: { kind: 'every-n-days', interval: 3 }, from: 'closed' }, { rule: { kind: 'every_n_days', interval: 3 }, from: 'closed' }],
    ];
    for (const [ui, api] of pairs) {
      expect(toApiRecurrence(ui)).toEqual(api);
      expect(toRecurrence(toApiRecurrence(ui))).toEqual(ui);
    }
    expect(toRecurrence(null)).toBeNull();
  });

  it('[web-api:recurrence] the rule key sits under the task key, per workspace; saving the rule rereads only the tasks', () => {
    expect(recurrenceKeys.task(WS, 'TASK-7')).toEqual([...queryKeys.task(WS, 'TASK-7'), 'recurrence']);
    expect(recurrenceKeys.task(OTHER_WS, 'TASK-7')).not.toEqual(recurrenceKeys.task(WS, 'TASK-7'));
    expect(keysAffectedByRecurrenceWrite(WS)).toEqual([queryKeys.tasks(WS)]);
    expect(recurrenceKeys.task(WS, 'TASK-7').slice(0, queryKeys.tasks(WS).length)).toEqual([...queryKeys.tasks(WS)]);
    expect(keysAffectedByRecurrenceWrite(WS)).not.toContainEqual(queryKeys.lists(WS));
  });

  it('[web-api:recurrence] the panel shows the task rule (null when it does not repeat)', () => {
    const parts = { task: task(), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [] };
    expect(toTaskView({ ...parts, recurrence: WEEKLY }, CONTEXT, ME)?.detail.recurrence).toEqual(WEEKLY);
    expect(toTaskView({ ...parts, recurrence: null }, CONTEXT, ME)?.detail.recurrence).toBeNull();
  });
});

describe('[web-api:recurrence-activity] the recurrence activity', () => {
  const base = { id: ENTRY, revision: null, createdAt: '2026-11-17T12:00:00.000Z', actor: ACTORS[0], session: null, changes: [] };
  const statuses = CONTEXT.index.get(LIST)?.statuses ?? [];

  it('[web-api:recurrence-activity] set_recurrence becomes "started repeating the task" with the rule, or "stopped repeating the task"', () => {
    const entries = ListTaskActivityOutput.parse({
      items: [
        { ...base, operation: 'set_recurrence', detail: { kind: 'recurrence', recurrence: API_WEEKLY } },
        { ...base, id: '00000000-0000-4000-8000-000000000202', operation: 'set_recurrence', detail: { kind: 'recurrence', recurrence: { rule: { kind: 'every_n_days', interval: 3 }, from: 'due' } } },
        { ...base, id: '00000000-0000-4000-8000-000000000203', operation: 'set_recurrence', detail: { kind: 'recurrence', recurrence: null } },
      ],
      nextCursor: null,
    }).items;

    expect(toActivityEntries(entries, statuses, CONTEXT.actors, ME).map((entry) => [entry.action, entry.from, entry.to])).toEqual([
      ['stopped repeating the task', null, null],
      ['started repeating the task', null, 'Every 3 days'],
      ['started repeating the task', null, 'Every week: Mon, Wed'],
    ]);
  });

  it('[web-api:recurrence-activity] spawn_occurrence becomes "created the next occurrence" with the ref and the due date in the locale format', () => {
    const entries = ListTaskActivityOutput.parse({
      items: [{ ...base, operation: 'spawn_occurrence', detail: { kind: 'occurrence', ref: 'TASK-9', dueDate: '2026-11-20' } }],
      nextCursor: null,
    }).items;

    expect(toActivityEntries(entries, statuses, CONTEXT.actors, ME)).toEqual([
      expect.objectContaining({ action: 'created the next occurrence', from: null, to: 'TASK-9, due Nov 20, 2026' }),
    ]);
  });

  it('[web-api:recurrence-activity] the undo explains the occurrence that stays', () => {
    expect(undoPhrase('occurrence_by_recurrence')).toBe('Next occurrence created when the recurring task was closed; stays as is.');
  });
});
