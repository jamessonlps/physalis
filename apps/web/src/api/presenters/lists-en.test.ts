import { STATUS_TEMPLATES_BY_LOCALE, TaskSummary } from '@physalis/contracts';
import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

import type { TaskSummary as UiTaskSummary } from '@physalis/ui';

forceLocale('en');
const { ApiError } = await import('../core/errors');
const { bulkKeptText, bulkOccurrencesText, bulkSkippedText } = await import('./bulk');
const { moveRefusalText, undoMoveText } = await import('./organize');
const { statusErrorMessage } = await import('./statuses');
const { toStatusTemplates } = await import('../mappers/statuses');
const { toParentCandidates } = await import('../mappers/organize');
const { workBlockOf } = await import('../mappers/my-work');

const SPACE = '00000000-0000-4000-8000-000000000001';
const LIST = '00000000-0000-4000-8000-000000000010';
const STATUS = '00000000-0000-4000-8000-000000000020';

function candidate(n: number, parent: number | null) {
  const idOf = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
  return TaskSummary.parse({
    id: idOf(100 + n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: LIST,
    parentTaskId: parent === null ? null : idOf(100 + parent),
    statusId: STATUS,
    statusGroup: 'active',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: 1,
    updatedByActorId: null,
    updatedAt: '2026-11-06T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
  });
}

const failure = (init: Partial<ConstructorParameters<typeof ApiError>[0]> & Pick<ConstructorParameters<typeof ApiError>[0], 'kind'>) =>
  new ApiError({ status: null, traceId: null, ...init });

describe('[i18n:lists-en] the sentences of lists, statuses and moves in English', () => {
  it('[i18n:lists-en] tells which tasks a bulk action left out, one sentence per reason', () => {
    const skipped = [
      { taskId: LIST, ref: 'TASK-1', reason: 'conflict' as const },
      { taskId: LIST, ref: 'TASK-2', reason: 'not-found' as const },
      { taskId: LIST, ref: 'TASK-3', reason: 'not-found' as const },
      { taskId: LIST, ref: 'TASK-4', reason: 'start-after-due' as const },
    ];

    expect(bulkSkippedText(skipped)).toBe(
      'TASK-1 changed while you were selecting and was left out. TASK-2, TASK-3 no longer exist or were archived and were left out. TASK-4 would start after the due date and was left out.',
    );
    expect([0, 1, 2].map(bulkKeptText)).toEqual(['', '1 task changed later and was left as is.', '2 tasks changed later and were left as is.']);
    expect(bulkSkippedText([])).toBe('');
    expect(bulkOccurrencesText(0)).toBe('');
    expect(bulkOccurrencesText(1)).toBe('The next occurrences created on closing stay as they are.');
  });

  it('[i18n:lists-en] says why a move was refused and how much of it was undone', () => {
    expect((['not-found', 'same-list', 'mapping', 'conflict'] as const).map((reason) => moveRefusalText({ ok: false, reason }))).toEqual([
      'The destination list or the task no longer exists.',
      'The task is already in this list.',
      'The destination has no status for every group of the tasks. Choose one for each row.',
      'One of the tasks changed while you were choosing the destination. Open the task again and try moving it.',
    ]);
    expect(undoMoveText({ restored: ['TASK-1'], kept: [] })).toEqual({ title: 'Move undone', description: null });
    expect(undoMoveText({ restored: ['TASK-1'], kept: ['TASK-2'] })).toEqual({
      title: '1 of 2 tasks came back',
      description: 'The others changed after the move and stayed where they are.',
    });
  });

  it('[i18n:lists-en] explains why a status write was not saved', () => {
    expect(statusErrorMessage(failure({ kind: 'validation', issues: [{ path: [], code: 'status_limit' }] }))).toBe('The list reached the limit of 30 statuses.');
    expect(statusErrorMessage(failure({ kind: 'conflict', reason: 'order' }))).toBe('The order changed in another tab; we reloaded the list.');
    expect(statusErrorMessage(failure({ kind: 'not-found' }))).toBe('The status or the list no longer exists; we reloaded the list.');
    expect(statusErrorMessage(failure({ kind: 'rejected' }))).toBe("Couldn't save the change. Try again.");
    expect(statusErrorMessage(failure({ kind: 'rejected', traceId: 'abc' }))).toBe("Couldn't save the change. Try again. Trace ID: abc.");
  });

  it('[i18n:lists-en] offers the status templates with the names the server writes in English', () => {
    expect(toStatusTemplates().map((template) => template.name)).toEqual(STATUS_TEMPLATES_BY_LOCALE.en.map((template) => template.name));
  });

  it('[i18n:lists-en] says why a task cannot be picked as parent', () => {
    const loaded = [candidate(2, 1), candidate(3, 5), candidate(5, null), candidate(4, 777)];

    const reasons = toParentCandidates({ id: candidate(1, null).id, ref: 'TASK-1', listId: LIST }, loaded, new Map()).map((item) => item.blockedReason);

    expect(reasons).toEqual(['Already a subtask of TASK-1.', 'Already a subtask of TASK-5.', null, 'Already a subtask of another task.']);
  });

  it('[i18n:lists-en] puts the tasks of an unknown list under the English placeholders', () => {
    const task: UiTaskSummary = {
      id: SPACE,
      ref: 'TASK-1',
      title: 'Task',
      status: { id: STATUS, name: 'To do', group: 'not-started' },
      priority: 'none',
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
      updatedBy: { id: '', name: '', kind: 'human' },
      updatedAt: '',
      revision: 0,
    };

    const block = workBlockOf('week', { tasks: [{ task, listId: LIST }], total: 1 }, new Map());

    expect(block.spaces.map((space) => [space.name, space.lists.map((list) => list.name)])).toEqual([['No space', ['Unavailable list']]]);
  });
});
