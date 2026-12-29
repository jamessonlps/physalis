import { beforeEach, describe, expect, it } from 'vitest';

import {
  applyStatusWrite,
  createStatus,
  deleteStatus,
  reorderStatus,
  replaceStatuses,
  statusSimMessage,
  statusUsage,
  updateStatus,
  type StatusSimResult,
} from './status-sim';
import { getState, mutate, resetState } from './engine/store';
import type { AppState } from './engine/types';

const BACKEND = 'backend';
const TO_DO = 'backend:to-do';
const IN_PROGRESS = 'backend:in-progress';
const IN_REVIEW = 'backend:review';
const DONE = 'backend:completed';

beforeEach(() => {
  resetState();
});

function ok<T>(result: StatusSimResult<T>): { state: AppState; value: T } {
  if (!result.ok) throw new Error(`the operation was refused: ${result.code}`);
  return result;
}

function names(state: AppState, listId = BACKEND): string[] {
  return statusUsage(state, listId).map((status) => `${status.name}:${status.group}`);
}

function tasksIn(state: AppState, statusId: string) {
  return Object.values(state.tasks).filter((task) => task.statusId === statusId);
}

function refused(result: StatusSimResult<unknown>): string {
  if (result.ok) throw new Error('the operation should have been refused');
  return result.code;
}

function withRenamedToDo(): AppState {
  return ok(updateStatus(getState(), BACKEND, TO_DO, { name: 'Waiting' })).state;
}

describe('[web:status-mock] create and read the usage', () => {
  it('[web:status-mock] the usage counts the open and archived tasks of each status, in order (group, position)', () => {
    const [first] = tasksIn(getState(), IN_REVIEW);
    if (!first) throw new Error('the prototype list changed');
    mutate((state) => ({ ...state, tasks: { ...state.tasks, [first.id]: { ...first, archived: true } } }));

    expect(statusUsage(getState(), BACKEND).map((status) => [status.name, status.taskCount, status.archivedCount])).toEqual([
      ['To do', 6, 0],
      ['In progress', 4, 0],
      ['In review', 0, 1],
      ['Done', 4, 0],
    ]);
    expect(statusUsage(getState(), 'list-that-does-not-exist')).toEqual([]);
  });

  it('[web:status-mock] the new status goes to the end of the group, with the name trimmed, in NFC, and the requested colour', () => {
    const { state, value } = ok(createStatus(getState(), BACKEND, { name: '  Recording '.normalize('NFD'), color: 'orange', group: 'active' }));

    expect(value.name).toBe('Recording'.normalize('NFC'));
    expect(value.name.length).toBe('Recording'.normalize('NFC').length);
    expect(names(state)).toEqual(['To do:not-started', 'In progress:active', 'In review:active', 'Recording:active', 'Done:closed']);
    expect(statusUsage(state, BACKEND).find((status) => status.id === value.id)).toMatchObject({ color: 'orange', taskCount: 0 });
  });

  it('[web:status-mock] a name repeated in the list (without distinguishing case or the Unicode form) is name_taken; an empty name or one over 50 characters is invalid-name', () => {
    expect(refused(createStatus(getState(), BACKEND, { name: 'IN PROGRESS', color: 'gray', group: 'active' }))).toBe('name_taken');
    expect(refused(createStatus(getState(), BACKEND, { name: 'in review'.normalize('NFD'), color: 'gray', group: 'closed' }))).toBe('name_taken');
    expect(refused(createStatus(getState(), BACKEND, { name: '   ', color: 'gray', group: 'active' }))).toBe('invalid-name');
    expect(refused(createStatus(getState(), BACKEND, { name: 'x'.repeat(51), color: 'gray', group: 'active' }))).toBe('invalid-name');
    expect(ok(createStatus(getState(), BACKEND, { name: 'x'.repeat(50), color: 'gray', group: 'active' })).value.name).toHaveLength(50);
    expect(ok(createStatus(getState(), 'interface', { name: 'In progress 2', color: 'gray', group: 'active' })).value.name).toBe('In progress 2');
    expect(refused(createStatus(getState(), 'list-that-does-not-exist', { name: 'Any', color: 'gray', group: 'active' }))).toBe('not-found');
  });

  it('[web:status-mock] a list has at most 30 statuses: the 31st is status_limit, and nothing changes', () => {
    let state = getState();
    for (let n = statusUsage(state, BACKEND).length; n < 30; n += 1) {
      state = ok(createStatus(state, BACKEND, { name: `Stage ${String(n)}`, color: 'gray', group: 'active' })).state;
    }
    expect(statusUsage(state, BACKEND)).toHaveLength(30);
    expect(refused(createStatus(state, BACKEND, { name: 'One stage too many', color: 'gray', group: 'active' }))).toBe('status_limit');
  });
});

describe('[web:status-mock] edit', () => {
  it('[web:status-mock] renaming and changing the colour keep the id, the position and the tasks', () => {
    const { state, value } = ok(updateStatus(getState(), BACKEND, IN_PROGRESS, { name: 'Recording', color: 'red' }));

    expect(value).toMatchObject({ id: IN_PROGRESS, name: 'Recording', color: 'red', group: 'active' });
    expect(statusUsage(state, BACKEND).map((status) => [status.id, status.name, status.taskCount])).toEqual([
      [TO_DO, 'To do', 6],
      [IN_PROGRESS, 'Recording', 4],
      [IN_REVIEW, 'In review', 1],
      [DONE, 'Done', 4],
    ]);
    expect(ok(updateStatus(state, BACKEND, IN_PROGRESS, { name: 'RECORDING' })).value.name).toBe('RECORDING');
  });

  it('[web:status-mock] another status\'s name in the list is name_taken; a request with no field is empty_changes; a status that vanished is not-found', () => {
    expect(refused(updateStatus(getState(), BACKEND, IN_PROGRESS, { name: 'done' }))).toBe('name_taken');
    expect(refused(updateStatus(getState(), BACKEND, IN_PROGRESS, {}))).toBe('empty_changes');
    expect(refused(updateStatus(getState(), BACKEND, IN_PROGRESS, { name: '' }))).toBe('invalid-name');
    expect(refused(updateStatus(getState(), BACKEND, 'backend:vanished', { name: 'Another' }))).toBe('not-found');
    expect(refused(updateStatus(getState(), 'list-that-does-not-exist', IN_PROGRESS, { name: 'Another' }))).toBe('not-found');
  });

  it('[web:status-mock] changing the group moves the status to the end of the new group, without touching the tasks', () => {
    const before = getState().tasks;
    const { state } = ok(updateStatus(getState(), BACKEND, IN_PROGRESS, { group: 'closed' }));

    expect(names(state)).toEqual(['To do:not-started', 'In review:active', 'Done:closed', 'In progress:closed']);
    expect(state.tasks).toBe(before);
  });

  it('[web:status-mock] the last status of "Not started" or of "Closed" does not leave its group; the one of "Active" can', () => {
    expect(refused(updateStatus(getState(), BACKEND, TO_DO, { group: 'active' }))).toBe('last_in_group');
    expect(refused(updateStatus(getState(), BACKEND, DONE, { group: 'active' }))).toBe('last_in_group');
    expect(ok(updateStatus(getState(), BACKEND, DONE, { name: 'Delivered' })).value.group).toBe('closed');
    let state = ok(updateStatus(getState(), BACKEND, IN_PROGRESS, { group: 'not-started' })).state;
    state = ok(updateStatus(state, BACKEND, IN_REVIEW, { group: 'not-started' })).state;
    expect(names(state)).toEqual(['To do:not-started', 'In progress:not-started', 'In review:not-started', 'Done:closed']);
    expect(ok(updateStatus(state, BACKEND, TO_DO, { group: 'active' })).state.lists.find((list) => list.id === BACKEND)?.statuses.map((status) => status.group)).toEqual([
      'not-started',
      'not-started',
      'active',
      'closed',
    ]);
  });
});

describe('[web:status-mock] reorder', () => {
  const ordered = (state: AppState) => names(state).map((entry) => entry.split(':')[0]);

  it('[web:status-mock] reorders within the group: after one neighbor, before another and at the end, and only the status\'s group changes', () => {
    const afterReview = ok(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: IN_REVIEW, afterStatusId: null })).state;
    expect(ordered(afterReview)).toEqual(['To do', 'In review', 'In progress', 'Done']);

    const beforeInProgress = ok(reorderStatus(afterReview, BACKEND, IN_REVIEW, { beforeStatusId: null, afterStatusId: IN_PROGRESS })).state;
    expect(ordered(beforeInProgress)).toEqual(['To do', 'In review', 'In progress', 'Done']);

    const atEnd = ok(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: null, afterStatusId: null })).state;
    expect(ordered(atEnd)).toEqual(['To do', 'In review', 'In progress', 'Done']);

    const between = ok(reorderStatus(afterReview, BACKEND, IN_PROGRESS, { beforeStatusId: null, afterStatusId: IN_REVIEW })).state;
    expect(ordered(between)).toEqual(['To do', 'In progress', 'In review', 'Done']);
  });

  it('[web:status-mock] a neighbor from another group, one that vanished, the status itself or the inverted pair is an order conflict', () => {
    expect(refused(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: DONE, afterStatusId: null }))).toBe('order');
    expect(refused(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: null, afterStatusId: TO_DO }))).toBe('order');
    expect(refused(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: 'backend:vanished', afterStatusId: null }))).toBe('order');
    expect(refused(reorderStatus(getState(), BACKEND, IN_PROGRESS, { beforeStatusId: IN_PROGRESS, afterStatusId: null }))).toBe('order');
    expect(refused(reorderStatus(getState(), BACKEND, 'backend:to-do', { beforeStatusId: IN_REVIEW, afterStatusId: IN_PROGRESS }))).toBe('order');
    expect(refused(reorderStatus(getState(), BACKEND, 'backend:vanished', { beforeStatusId: null, afterStatusId: null }))).toBe('not-found');
  });
});

describe('[web:status-mock] delete', () => {
  it('[web:status-mock] with no tasks, it deletes without a destination; the last one of "Not started" or "Closed" cannot be deleted', () => {
    const created = ok(createStatus(getState(), BACKEND, { name: 'Empty', color: 'gray', group: 'active' }));
    const { state, value } = ok(deleteStatus(created.state, BACKEND, created.value.id, null));
    expect(value).toEqual({ movedCount: 0 });
    expect(names(state)).toEqual(names(getState()));

    expect(refused(deleteStatus(getState(), BACKEND, TO_DO, IN_PROGRESS))).toBe('last_in_group');
    expect(refused(deleteStatus(getState(), BACKEND, DONE, IN_PROGRESS))).toBe('last_in_group');
    expect(refused(deleteStatus(getState(), BACKEND, 'backend:vanished', null))).toBe('not-found');
  });

  it('[web:status-mock] with tasks, the destination is required, and it cannot be the status itself, one from another list or a nonexistent one', () => {
    expect(refused(deleteStatus(getState(), BACKEND, IN_PROGRESS, null))).toBe('destination_required');
    expect(refused(deleteStatus(getState(), BACKEND, IN_PROGRESS, IN_PROGRESS))).toBe('destination_is_source');
    expect(refused(deleteStatus(getState(), BACKEND, IN_PROGRESS, 'interface:in-progress'))).toBe('status_outside_list');
    expect(refused(deleteStatus(getState(), BACKEND, IN_PROGRESS, 'backend:vanished'))).toBe('not-found');
    expect(names(getState())).toHaveLength(4);
  });

  it('[web:status-mock] the archived ones also ask for a destination', () => {
    const created = ok(createStatus(getState(), BACKEND, { name: 'Archived only', color: 'gray', group: 'active' }));
    const [any] = tasksIn(created.state, IN_PROGRESS);
    if (!any) throw new Error('the prototype list changed');
    const state: AppState = { ...created.state, tasks: { ...created.state.tasks, [any.id]: { ...any, statusId: created.value.id, archived: true } } };

    expect(refused(deleteStatus(state, BACKEND, created.value.id, null))).toBe('destination_required');
    expect(ok(deleteStatus(state, BACKEND, created.value.id, IN_PROGRESS)).value).toEqual({ movedCount: 1 });
  });

  it('[web:status-mock] the tasks go to the destination, each one with the revision plus one and its activity, and no recurrence occurrence is born, not even with a closed destination', () => {
    const [recurring] = tasksIn(getState(), IN_PROGRESS);
    if (!recurring) throw new Error('the prototype list changed');
    mutate((state) => ({
      ...state,
      tasks: { ...state.tasks, [recurring.id]: { ...recurring, recurrence: { rule: { kind: 'daily' }, from: 'due' }, dueDate: state.today } },
    }));
    const before = getState();
    const moved = tasksIn(before, IN_PROGRESS);
    const total = Object.keys(before.tasks).length;

    const { state, value } = ok(deleteStatus(before, BACKEND, IN_PROGRESS, DONE));

    expect(value).toEqual({ movedCount: moved.length });
    expect(names(state)).toEqual(['To do:not-started', 'In review:active', 'Done:closed']);
    expect(Object.keys(state.tasks)).toHaveLength(total);
    for (const task of moved) {
      const now = state.tasks[task.id];
      expect(now?.statusId, task.ref).toBe(DONE);
      expect(now?.revision, task.ref).toBe(task.revision + 1);
      expect(
        state.activity.filter((entry) => entry.taskId === task.id).at(-1),
        task.ref,
      ).toMatchObject({ kind: 'updated', changes: [{ field: 'statusId', before: IN_PROGRESS, after: DONE }] });
    }
    expect(tasksIn(state, IN_PROGRESS)).toEqual([]);
    expect(tasksIn(state, TO_DO).every((task) => task === before.tasks[task.id])).toBe(true);
  });
});

describe('[web:status-mock] replacing with a template or with the statuses of another list', () => {
  it('[web:status-mock] the template keeps the id of whoever has the same name and group; the others leave and the tasks go to the first one of the same group', () => {
    const before = getState();
    const { state, value } = ok(replaceStatuses(before, BACKEND, { kind: 'template', templateId: 'video' }));

    expect(names(state)).toEqual([
      'Idea:not-started',
      'Script:active',
      'Recording:active',
      'Editing:active',
      'Review:active',
      'Scheduled:active',
      'Published:closed',
    ]);
    expect(value).toEqual({ movedCount: 15 });
    const usage = statusUsage(state, BACKEND);
    expect(usage.map((status) => [status.name, status.taskCount])).toEqual([
      ['Idea', 6],
      ['Script', 5],
      ['Recording', 0],
      ['Editing', 0],
      ['Review', 0],
      ['Scheduled', 0],
      ['Published', 4],
    ]);
    expect(usage.map((status) => status.color)).toEqual(['gray', 'purple', 'orange', 'yellow', 'pink', 'teal', 'green']);
  });

  it('[web:status-mock] the status with the same name and group takes the template\'s colour and position, and keeps the id and the tasks', () => {
    const { state, value } = ok(replaceStatuses(withRenamedToDo(), BACKEND, { kind: 'template', templateId: 'kanban' }));

    expect(names(state)).toEqual(['Backlog:not-started', 'To do:not-started', 'In progress:active', 'In review:active', 'Done:closed']);
    expect(value).toEqual({ movedCount: 6 });
    const usage = statusUsage(state, BACKEND);
    expect(usage.find((status) => status.name === 'In progress')).toMatchObject({ id: IN_PROGRESS, color: 'blue', taskCount: 4 });
    expect(usage.find((status) => status.name === 'In review')).toMatchObject({ id: IN_REVIEW, color: 'purple', taskCount: 1 });
    expect(usage.find((status) => status.name === 'Done')).toMatchObject({ id: DONE, color: 'green', taskCount: 4 });
    expect(usage.find((status) => status.name === 'Backlog')?.taskCount).toBe(6);
    expect(usage.find((status) => status.id === TO_DO)).toBeUndefined();
    for (const task of Object.values(state.tasks).filter((item) => item.listId === BACKEND)) {
      expect(usage.some((status) => status.id === task.statusId), task.ref).toBe(true);
    }
  });

  it('[web:status-mock] the moved tasks go up in revision and gain the activity; the ones that stay in the same status do not change', () => {
    const before = withRenamedToDo();
    const { state } = ok(replaceStatuses(before, BACKEND, { kind: 'template', templateId: 'kanban' }));
    const [stays] = tasksIn(before, IN_PROGRESS);
    const [moves] = tasksIn(before, TO_DO);
    if (!stays || !moves) throw new Error('the prototype list changed');

    expect(state.tasks[stays.id]).toBe(before.tasks[stays.id]);
    expect(state.tasks[moves.id]?.revision).toBe(moves.revision + 1);
    expect(state.activity.filter((entry) => entry.taskId === moves.id).at(-1)?.changes).toEqual([{ field: 'statusId', before: TO_DO, after: state.tasks[moves.id]?.statusId }]);
  });

  it('[web:status-mock] copying from another list uses its statuses; copying from the list itself is same_list; an unknown template is unknown_template; a list that vanished is not-found', () => {
    const { state } = ok(replaceStatuses(getState(), BACKEND, { kind: 'list', listId: 'readings' }));
    expect(names(state)).toEqual(['Queued:not-started', 'Reading:active', 'Read:closed', 'Abandoned:closed']);

    expect(refused(replaceStatuses(getState(), BACKEND, { kind: 'list', listId: BACKEND }))).toBe('same_list');
    expect(refused(replaceStatuses(getState(), BACKEND, { kind: 'template', templateId: 'does-not-exist' }))).toBe('unknown_template');
    expect(refused(replaceStatuses(getState(), BACKEND, { kind: 'list', listId: 'list-that-does-not-exist' }))).toBe('not-found');
    expect(refused(replaceStatuses(getState(), 'list-that-does-not-exist', { kind: 'template', templateId: 'video' }))).toBe('not-found');
  });

  it('[web:status-mock] a group with tasks and no status in the new set is status_mapping; a set with no "Not started" or no "Closed" is last_in_group', () => {
    const withoutActive = ok(deleteStatus(getState(), 'routine', 'routine:doing', null)).state;
    expect(refused(replaceStatuses(withoutActive, BACKEND, { kind: 'list', listId: 'routine' }))).toBe('status_mapping');

    const withoutClosed: AppState = {
      ...getState(),
      lists: getState().lists.map((list) => (list.id === 'routine' ? { ...list, statuses: list.statuses.filter((status) => status.group !== 'closed') } : list)),
    };
    expect(refused(replaceStatuses(withoutClosed, BACKEND, { kind: 'list', listId: 'routine' }))).toBe('last_in_group');
  });
});

describe('[web:status-mock] writing to storage', () => {
  it('[web:status-mock] the operation that holds writes the state and returns no sentence; the one the rule refuses returns the sentence and changes nothing', () => {
    const before = getState();

    expect(applyStatusWrite((state) => createStatus(state, BACKEND, { name: 'Recording', color: 'orange', group: 'active' }))).toBeNull();
    expect(names(getState())).toContain('Recording:active');

    const afterCreate = getState();
    expect(applyStatusWrite((state) => createStatus(state, BACKEND, { name: 'recording', color: 'gray', group: 'active' }))).toBe('A status with this name already exists.');
    expect(getState().lists).toBe(afterCreate.lists);
    expect(afterCreate.lists).not.toBe(before.lists);
  });

  it('[web:status-mock] the sentence of each refusal is the API mode\'s', () => {
    expect(statusSimMessage('order')).toBe('The order changed in another tab; we reloaded the list.');
    expect(statusSimMessage('not-found')).toBe('The status or the list no longer exists; we reloaded the list.');
    expect(statusSimMessage('invalid-name')).toBe('Use 1 to 50 characters.');
    expect(statusSimMessage('destination_required')).toBe("Choose where this status's tasks go.");
    expect(statusSimMessage('last_in_group')).toBe('Every list needs at least one status in Not started and one in Closed.');
    expect(statusSimMessage('status_limit')).toBe('The list reached the limit of 30 statuses.');
  });
});
