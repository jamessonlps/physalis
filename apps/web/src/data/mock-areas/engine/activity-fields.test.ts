import { ActivityEntry, TASK_CHANGE_FIELDS } from '@physalis/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { activityPhrases, ATTACHED_ACTION, NEXT_OCCURRENCE_ACTION, nameLookup, nextOccurrenceDetail, REMOVED_ATTACHMENT_ACTION, SCHEDULED_REMINDER_ACTION, UNKNOWN_ACTOR_NAME } from '../../../api/presenters/activity';
import { taskId } from '../seed/seed';
import { contractField, labelOfField } from './activity-fields';
import { applyChecklist, setRecurrence, setTaskFields, setTaskTags } from './content';
import { addReminder } from './content';
import { addLink, removeAttachment, removeLink, startUploads, stopAllUploads } from './workspace';
import { archiveTasks, restoreTasks } from './organize';
import { actorOf, listOf } from '../selectors/base';
import { activityOf, conflictOf } from '../selectors/task-detail';
import { sessionChanges, undoItems } from '../selectors/sessions';
import { appendActivity, getState, mutate, resetState, updateTask } from './store';
import type { ActivityRecord, FieldChange, TaskField } from './types';

let SEED_LINES = 0;

beforeEach(() => {
  resetState();
  SEED_LINES = activityOf(getState(), theTask()).length;
});

const TASK = taskId(116);
const ID = '00000000-0000-4000-8000-0000000000';

function theTask() {
  const task = getState().tasks[TASK];
  if (!task) throw new Error('task not found');
  return task;
}

function record(kind: ActivityRecord['kind'], changes: FieldChange[], sessionId: string | null = null) {
  mutate((current) => appendActivity(current, { taskId: TASK, actorId: current.currentActorId, at: current.now, kind, changes, sessionId, relatedTaskId: null }));
}

function simulatedLines() {
  return activityOf(getState(), theTask())
    .reverse()
    .map(({ action, from, to }) => [action, from, to])
    .slice(SEED_LINES);
}

function apiLines(operation: string, changes: { field: string; from: string | number | null; to: string | number | null }[]) {
  const state = getState();
  const task = theTask();
  const entry = ActivityEntry.parse({
    id: `${ID}02`,
    operation,
    revision: 2,
    createdAt: state.now,
    actor: { id: `${ID}01`, kind: 'user', name: 'Ana' },
    session: null,
    changes,
    detail: null,
  });
  const lookup = nameLookup(listOf(state, task.listId)?.statuses ?? [], { get: (id) => actorOf(state, id) });
  return activityPhrases(entry, lookup).map(({ action, from, to }) => [action, from, to]);
}

function apiPhrases(operation: string, detail: Record<string, unknown> | null) {
  const state = getState();
  const task = theTask();
  const entry = ActivityEntry.parse({
    id: `${ID}02`,
    operation,
    revision: 2,
    createdAt: state.now,
    actor: { id: `${ID}01`, kind: 'user', name: 'Ana' },
    session: null,
    changes: [],
    detail,
  });
  const lookup = nameLookup(listOf(state, task.listId)?.statuses ?? [], { get: (id) => actorOf(state, id) });
  return activityPhrases(entry, lookup).map(({ action, from, to }) => [action, from, to]);
}

describe('translating the simulated keys into the contract\'s keys', () => {
  it('[web-api:activity-presenter] each simulated field becomes the contract\'s, and the position, which only the simulated mode has, has no key', () => {
    const fields: TaskField[] = ['title', 'descriptionMd', 'statusId', 'priority', 'type', 'startDate', 'dueDate', 'estimateMinutes', 'assigneeId', 'position'];

    expect(fields.map(contractField)).toEqual([
      'title',
      'descriptionMd',
      'statusId',
      'priority',
      'taskType',
      'startDate',
      'dueDate',
      'estimateMinutes',
      'assigneeActorId',
      null,
    ]);
    expect(fields.flatMap((field) => contractField(field) ?? [])).toHaveLength(TASK_CHANGE_FIELDS.length);
  });

  it('[web-api:activity-presenter] the simulated field\'s label is the presenter\'s, and the position has its own', () => {
    expect(labelOfField('type')).toBe('type');
    expect(labelOfField('assigneeId')).toBe('assignee');
    expect(labelOfField('position')).toBe('position');
  });
});

describe('the simulated mode says the same as API mode', () => {
  it('[web-api:activity-presenter] the simulated change history has the same sentences and values that the presenter builds with the contract\'s keys', () => {
    const task = theTask();
    const list = listOf(getState(), task.listId);
    const other = list?.statuses.find((status) => status.id !== task.statusId);
    if (!other) throw new Error('a list with two statuses is expected');
    const simulated: FieldChange[] = [
      { field: 'statusId', before: task.statusId, after: other.id },
      { field: 'priority', before: 'normal', after: 'urgent' },
      { field: 'type', before: 'task', after: 'bug' },
      { field: 'startDate', before: null, after: '2026-11-16' },
      { field: 'dueDate', before: '2026-11-16', after: '2026-12-01' },
      { field: 'estimateMinutes', before: 90, after: null },
      { field: 'assigneeId', before: 'actor-that-vanished', after: getState().currentActorId },
      { field: 'title', before: 'Before', after: 'After' },
      { field: 'descriptionMd', before: 'a', after: 'b' },
    ];
    record('updated', simulated);
    record('undone', simulated.slice(0, 2));

    const contract = (changes: FieldChange[]) =>
      changes.map((change) => ({ field: contractField(change.field) ?? 'title', from: change.before, to: change.after }));

    expect(simulatedLines()).toEqual([
      ...apiLines('update_task', contract(simulated)),
      ...apiLines('undo_session', contract(simulated.slice(0, 2))),
    ]);
    const actions = simulatedLines().map(([action]) => action);
    expect(actions).toContain('changed type');
    expect(actions).toContain('undid the period change to priority');
    expect(actions).toContain('edited the description');
    expect(simulatedLines()).toContainEqual(['changed assignee', UNKNOWN_ACTOR_NAME, actorOf(getState(), getState().currentActorId).name]);
  });

  it('[web-api:activity-presenter] the status that vanished from the list and the empty priority have the same text as in API mode', () => {
    record('updated', [
      { field: 'statusId', before: 'vanished', after: theTask().statusId },
      { field: 'startDate', before: '2026-11-16', after: null },
    ]);

    expect(simulatedLines()).toEqual(
      apiLines('update_task', [
        { field: 'statusId', from: 'vanished', to: theTask().statusId },
        { field: 'startDate', from: '2026-11-16', to: null },
      ]),
    );
    expect(simulatedLines()[0]?.[1]).toBe('removed status');
  });

  it('[web-api:activity-presenter] the position change, which only the simulated mode has, uses the reordering sentence of API mode', () => {
    record('updated', [{ field: 'position', before: 'a0', after: 'a1' }]);

    expect(simulatedLines()).toEqual([['changed the task position', null, null]]);
    expect(simulatedLines()).toEqual(apiLines('reorder_task', []));
  });

  it('[web-api:activity-presenter] the simulated tag, field, recurrence and checklist changes use the presenter\'s sentences', () => {
    const state = getState();
    const own = theTask().tagIds;
    const tag = state.tags.find((item) => !own.includes(item.id));
    if (!tag) throw new Error('a tag outside the task is expected');
    setTaskTags(TASK, [...own, tag.id]);
    setTaskTags(TASK, own);
    const field = state.fieldDefs.find((item) => item.type === 'text');
    if (!field) throw new Error('a text field is expected');
    setTaskFields(TASK, { [field.id]: 'Acme' });
    setRecurrence(TASK, { rule: { kind: 'daily' }, from: 'due' });
    setRecurrence(TASK, null);
    applyChecklist(TASK, { kind: 'add', title: 'Shopping' });
    const checklist = getState().checklists.find((item) => item.taskId === TASK && item.title === 'Shopping');
    if (!checklist) throw new Error('the checklist was not created');
    applyChecklist(TASK, { kind: 'edit', checklistId: checklist.id, edit: { kind: 'add-item', text: 'Milk' } });
    applyChecklist(TASK, { kind: 'edit', checklistId: checklist.id, edit: { kind: 'delete' } });

    const lines = simulatedLines();
    expect(lines.map(([action]) => action)).toEqual([
      'added tag',
      'removed tag',
      `changed field ${field.name}`,
      'started repeating the task',
      'stopped repeating the task',
      'created the checklist',
      'added an item to checklist Shopping',
      'deleted the checklist',
    ]);
    expect(lines[0]?.[2]).toBe(tag.name);
    expect(lines[2]).toEqual([`changed field ${field.name}`, null, 'Acme']);
    expect(lines.slice(3, 5)).toEqual([
      ['started repeating the task', null, expect.any(String)],
      ['stopped repeating the task', null, null],
    ]);
  });

  it('[web-api:activity-presenter] archiving, restoring and linking tasks in the simulated mode use the API mode\'s sentences', () => {
    archiveTasks([TASK]);
    restoreTasks([TASK]);
    const other = Object.values(getState().tasks).find((item) => item.id !== TASK && !item.archived);
    if (!other) throw new Error('another task is expected');
    expect(addLink(TASK, 'blocked-by', other.ref)).toBe('ok');
    expect(addLink(TASK, 'related', other.ref)).toBe('ok');
    const link = getState().links.find((item) => item.type === 'related' && (item.fromId === TASK || item.toId === TASK));
    if (!link) throw new Error('the related link is expected');
    removeLink(link.id);

    expect(simulatedLines()).toEqual([
      ['archived the task', null, null],
      ['restored the task', null, null],
      ['now waits on', null, other.ref],
      ['linked to', null, other.ref],
      ['removed the link to', null, other.ref],
    ]);
  });

  it('[web-api:activity-presenter] the simulated reminder, attachment and next occurrence use the presenter\'s sentences and format', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    try {
      addReminder(TASK, { kind: 'before-due', daysBefore: 1, time: '09:00' });
      startUploads({ kind: 'task', id: TASK }, [new File(['x'], 'note.txt', { type: 'text/plain' })]);
      vi.advanceTimersByTime(60_000);
      const attachment = getState().attachments.find((item) => item.owner.kind === 'task' && item.owner.id === TASK);
      if (!attachment) throw new Error('the attachment was not created');
      removeAttachment(attachment.id);
      expect(simulatedLines()).toEqual([
        [SCHEDULED_REMINDER_ACTION, null, null],
        [ATTACHED_ACTION, null, 'note.txt'],
        [REMOVED_ATTACHMENT_ACTION, null, 'note.txt'],
      ]);
      expect(apiPhrases('add_reminder', null)).toEqual([[SCHEDULED_REMINDER_ACTION, null, null]]);
      expect(apiPhrases('add_attachment', { kind: 'attachment', attachmentId: `${ID}06`, name: 'note.txt' })).toEqual([[ATTACHED_ACTION, null, 'note.txt']]);
      expect(apiPhrases('remove_attachment', { kind: 'attachment', attachmentId: `${ID}06`, name: 'note.txt' })).toEqual([[REMOVED_ATTACHMENT_ACTION, null, 'note.txt']]);
    } finally {
      stopAllUploads();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }

    setRecurrence(TASK, { rule: { kind: 'daily' }, from: 'due' });
    const closed = listOf(getState(), theTask().listId)?.statuses.find((status) => status.group === 'closed');
    if (!closed) throw new Error('a closed status is expected');
    const result = updateTask(TASK, { statusId: closed.id }, theTask().revision);
    if (!result.ok || result.spawnedRef === undefined) throw new Error('the next occurrence was not created');
    const spawned = getState().tasks[Object.keys(getState().tasks).find((id) => getState().tasks[id]?.ref === result.spawnedRef) ?? ''];
    if (!spawned?.dueDate) throw new Error('the spawned task needs a due date');
    const line = simulatedLines().find(([action]) => action === NEXT_OCCURRENCE_ACTION);
    expect(line).toEqual([NEXT_OCCURRENCE_ACTION, null, nextOccurrenceDetail(result.spawnedRef, spawned.dueDate)]);
    expect(apiPhrases('spawn_occurrence', { kind: 'occurrence', ref: result.spawnedRef, dueDate: spawned.dueDate })).toEqual([line]);
  });

  it('[web-api:activity-presenter] the actor the state does not know has the API mode\'s name', () => {
    expect(actorOf(getState(), 'nobody').name).toBe('Unknown actor');
  });

  it('[web-api:activity-presenter] the conflict uses the presenter\'s labels', () => {
    const conflict = conflictOf(getState(), { actorId: getState().currentActorId, at: getState().now, theirFields: ['type', 'position'], yourFields: ['assigneeId', 'title'] });
    expect(conflict.theirChanges).toEqual(['type', 'position']);
    expect(conflict.yourChanges).toEqual(['assignee', 'title']);
  });
});

describe('the simulated session summary and undo preview', () => {
  it('[web-api:activity-presenter] the summary of what the session changed uses the API mode\'s sentence (label with an article, "from A to B" joined by "and")', () => {
    const session = getState().sessions[0];
    if (!session) throw new Error('a session is expected');
    const task = theTask();
    const other = listOf(getState(), task.listId)?.statuses.find((status) => status.id !== task.statusId);
    if (!other) throw new Error('a list with two statuses is expected');
    record(
      'updated',
      [
        { field: 'statusId', before: task.statusId, after: other.id },
        { field: 'priority', before: 'normal', after: 'high' },
        { field: 'descriptionMd', before: 'a', after: 'b' },
        { field: 'position', before: 'a0', after: 'a1' },
      ],
      session.id,
    );

    const detail = sessionChanges(getState(), session.id).find((change) => change.ref === task.ref && change.action === 'updated')?.detail;
    const before = listOf(getState(), task.listId)?.statuses.find((status) => status.id === task.statusId)?.name ?? '';
    expect(detail).toBe(`status from ${before} to ${other.name}, priority from Normal to High, description, and position`);
  });

  it('[web-api:activity-presenter] the undo preview names the fields with the presenter\'s labels', () => {
    const items = undoItems(getState(), 'session-obsidian');

    expect(items.filter((item) => item.effect === 'restore').map((item) => item.detail)).toContain('Status goes back to To do');
  });
});
