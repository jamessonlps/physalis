import { ActivityEntry } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import {
  activityPhrases,
  changeSummary,
  CHECKLIST_ACTIONS,
  displayValue,
  fieldChangeAction,
  fieldLabel,
  fieldPhrase,
  fieldValueText,
  linkAction,
  nameLookup,
  recurrenceChange,
  tagAction,
  type NameLookup,
} from './activity';

const ID = '00000000-0000-4000-8000-0000000000';
const ACTOR = { id: `${ID}01`, kind: 'user', name: 'Ana' } as const;

function entry(operation: string, overrides: Record<string, unknown> = {}) {
  return ActivityEntry.parse({
    id: `${ID}02`,
    operation,
    revision: 2,
    createdAt: '2026-11-08T13:00:00.000Z',
    actor: ACTOR,
    session: null,
    changes: [],
    detail: null,
    ...overrides,
  });
}

const STATUSES = [
  { id: 'todo', name: 'To do' },
  { id: 'done', name: 'Done' },
];
const ACTORS = new Map([['ana', { name: 'Ana' }]]);
const LOOKUP: NameLookup = nameLookup(STATUSES, { get: (id) => ACTORS.get(id) ?? { name: 'Unknown actor' } });

const rows = (phrases: ReturnType<typeof activityPhrases>) => phrases.map(({ action, from, to }) => [action, from, to]);

describe('activity presenter: labels and values', () => {
  it('[web-api:activity-presenter] the label of each contract field, with the article, the way the activity sentences write it', () => {
    expect(
      (['title', 'descriptionMd', 'statusId', 'priority', 'taskType', 'startDate', 'dueDate', 'assigneeActorId', 'estimateMinutes'] as const).map(fieldLabel),
    ).toEqual(['title', 'description', 'status', 'priority', 'type', 'start date', 'due date', 'assignee', 'estimate']);
  });

  it('[web-api:activity-presenter] the displayed value of each field: status and actor by name, labels, Brazilian date, estimate and empty', () => {
    expect(displayValue('statusId', 'done', LOOKUP)).toBe('Done');
    expect(displayValue('statusId', 'gone', LOOKUP)).toBe('removed status');
    expect(displayValue('priority', 'urgent', LOOKUP)).toBe('Urgent');
    expect(displayValue('priority', 'very high', LOOKUP)).toBe('very high');
    expect(displayValue('priority', null, LOOKUP)).toBe('No priority');
    expect(displayValue('taskType', 'milestone', LOOKUP)).toBe('Milestone');
    expect(displayValue('taskType', 'epico', LOOKUP)).toBe('epico');
    expect(displayValue('startDate', '2026-11-16', LOOKUP)).toBe('Nov 16, 2026');
    expect(displayValue('dueDate', '2026-12-01', LOOKUP)).toBe('Dec 1, 2026');
    expect(displayValue('estimateMinutes', 90, LOOKUP)).toBe('1 h 30 min');
    expect(displayValue('estimateMinutes', 'a lot', LOOKUP)).toBe('a lot');
    expect(displayValue('assigneeActorId', 'ana', LOOKUP)).toBe('Ana');
    expect(displayValue('assigneeActorId', 'nobody', LOOKUP)).toBe('Unknown actor');
    expect(displayValue('title', 'Paint the living room', LOOKUP)).toBe('Paint the living room');
    expect(displayValue('title', null, LOOKUP)).toBe('empty');
    expect(displayValue('dueDate', null, LOOKUP)).toBe('empty');
  });

  it('[web-api:activity-presenter] the description never shows the text: the value is null, even with text and with empty', () => {
    expect(displayValue('descriptionMd', 'Buy paint', LOOKUP)).toBeNull();
    expect(displayValue('descriptionMd', null, LOOKUP)).toBeNull();
  });

  it('[web-api:activity-presenter] the value of a custom field: empty, Brazilian date and number, text and dropdown label as they are', () => {
    expect(fieldValueText('text', null)).toBe('empty');
    expect(fieldValueText('date', '2027-01-31')).toBe('Jan 31, 2027');
    expect(fieldValueText('number', 0.5)).toBe('0.5');
    expect(fieldValueText('number', '7')).toBe('7');
    expect(fieldValueText('dropdown', 'High')).toBe('High');
  });
});

describe('activity presenter: sentences', () => {
  it('[web-api:activity-presenter] the sentence for a field change: changed, undid the session change, undid in a batch, and the edited and restored description', () => {
    expect(fieldChangeAction('priority', 'change')).toBe('changed priority');
    expect(fieldChangeAction('statusId', 'undo_session')).toBe('undid the period change to status');
    expect(fieldChangeAction('dueDate', 'undo_bulk')).toBe('undid the bulk change to due date');
    expect(fieldChangeAction('descriptionMd', 'change')).toBe('edited the description');
    expect(fieldChangeAction('descriptionMd', 'undo_bulk')).toBe('edited the description');
    expect(fieldChangeAction('descriptionMd', 'undo_session')).toBe('restored the description');
  });

  it('[web-api:activity-presenter] the sentence for the tag, the link, the custom field and the recurrence', () => {
    expect(tagAction(true)).toBe('added tag');
    expect(tagAction(false)).toBe('removed tag');
    expect([linkAction('blocked_by'), linkAction('blocks'), linkAction('related')]).toEqual(['now waits on', 'now blocks', 'linked to']);
    expect(recurrenceChange(null)).toEqual({ action: 'stopped repeating the task', from: null, to: null });
    expect(recurrenceChange({ rule: { kind: 'daily' }, from: 'due' })).toMatchObject({ action: 'started repeating the task', from: null });
  });

  it('[web-api:activity-presenter] the checklist sentence for each operation, with what changed in "from" and "to"', () => {
    const detail = (overrides: Record<string, unknown>) =>
      entry('x', { detail: { kind: 'checklist', checklistId: `${ID}03`, title: 'Shopping', text: null, previousTitle: null, previousText: null, done: null, ...overrides } });
    const phrase = (operation: string, overrides: Record<string, unknown> = {}) => rows(activityPhrases({ ...detail(overrides), operation }, LOOKUP))[0];

    expect(phrase('create_checklist')).toEqual(['created the checklist', null, 'Shopping']);
    expect(phrase('rename_checklist', { previousTitle: 'List' })).toEqual(['renamed the checklist', 'List', 'Shopping']);
    expect(phrase('delete_checklist')).toEqual(['deleted the checklist', null, 'Shopping']);
    expect(phrase('add_checklist_item', { text: 'Milk' })).toEqual(['added an item to checklist Shopping', null, 'Milk']);
    expect(phrase('update_checklist_item', { text: 'Whole milk', previousText: 'Milk' })).toEqual(['edited an item in checklist Shopping', 'Milk', 'Whole milk']);
    expect(phrase('update_checklist_item', { text: 'Milk', done: true })).toEqual(['completed an item in checklist Shopping', null, 'Milk']);
    expect(phrase('update_checklist_item', { text: 'Milk', done: false })).toEqual(['reopened an item in checklist Shopping', null, 'Milk']);
    expect(phrase('delete_checklist_item', { text: 'Milk' })).toEqual(['deleted an item from checklist Shopping', 'Milk', null]);
    expect(phrase('reorder_checklist_items')).toEqual(['reordered items in checklist Shopping', null, null]);
    expect(CHECKLIST_ACTIONS.toggleItem('Shopping', true)).toBe('completed an item in checklist Shopping');
  });

  it('[web-api:activity-presenter] the summary of what changed: the label with "from" and "to", only the label without values, and nothing without changes', () => {
    expect(changeSummary([])).toBeNull();
    expect(
      changeSummary([
        { label: 'status', from: 'To do', to: 'In progress' },
        { label: 'priority', from: 'Normal', to: 'High' },
      ]),
    ).toBe('status from To do to In progress and priority from Normal to High');
    expect(changeSummary([{ label: 'description', from: null, to: null }])).toBe('description');
    expect(changeSummary([{ label: 'description', from: 'x', to: null }])).toBe('description');
  });

  it('[web-api:activity-presenter] the custom field sentence: the field name and the values before and after', () => {
    const detail = entry('set_field_value', { detail: { kind: 'field', fieldId: `${ID}04`, name: 'Level', type: 'dropdown', from: 'High', to: null } }).detail;
    if (detail?.kind !== 'field') throw new Error('field detail expected');
    expect(fieldPhrase(detail)).toEqual({ action: 'changed field Level', from: 'High', to: 'empty' });
  });
});

describe('[web-api:activity-link-doc] the sentences of the link between a task and a doc', () => {
  it('[web-api:activity-pull-request] link_pull_request becomes "linked PR" and unlink_pull_request "unlinked PR", with owner/repo#n', () => {
    const pullRequest = { kind: 'pull_request', pullRequestId: `${ID}08`, owner: 'octo', repo: 'app', number: 42 };
    expect(rows(activityPhrases(entry('link_pull_request', { detail: pullRequest }), LOOKUP))).toEqual([['linked PR', null, 'octo/app#42']]);
    expect(rows(activityPhrases(entry('unlink_pull_request', { detail: pullRequest }), LOOKUP))).toEqual([['unlinked PR', null, 'octo/app#42']]);
  });

  it('[web-api:activity-link-doc] add_link becomes "linked doc" and remove_link "unlinked doc", with the ref of the doc', () => {
    const doc = { kind: 'link', linkId: `${ID}07`, relation: 'related', otherKind: 'doc', ref: 'DOC-5' };
    expect(rows(activityPhrases(entry('add_link', { detail: doc }), LOOKUP))).toEqual([['linked doc', null, 'DOC-5']]);
    expect(rows(activityPhrases(entry('remove_link', { detail: doc }), LOOKUP))).toEqual([['unlinked doc', null, 'DOC-5']]);
  });

  it('[web-api:activity-link-doc] the link between tasks keeps its sentences', () => {
    const task = { kind: 'link', linkId: `${ID}07`, relation: 'related', otherKind: 'task', ref: 'TASK-3' };
    expect(rows(activityPhrases(entry('add_link', { detail: task }), LOOKUP))).toEqual([['linked to', null, 'TASK-3']]);
    expect(rows(activityPhrases(entry('remove_link', { detail: task }), LOOKUP))).toEqual([['removed the link to', null, 'TASK-3']]);
  });
});

describe('activity presenter: the lines of each API entry', () => {
  it('[web-api:activity-presenter] each activity operation becomes the sentence the API mode used to show', () => {
    const cases: [string, Record<string, unknown>, unknown[]][] = [
      ['create_task', {}, ['created the task', null, null]],
      ['add_tag', { detail: { kind: 'tag', tagId: `${ID}05`, name: 'home' } }, ['added tag', null, 'home']],
      ['remove_tag', { detail: { kind: 'tag', tagId: `${ID}05`, name: 'home' } }, ['removed tag', null, 'home']],
      ['add_tag', {}, ['added tag', null, null]],
      ['set_field_value', { detail: { kind: 'field', fieldId: `${ID}04`, name: 'Client', type: 'text', from: 'Acme', to: 'Globex' } }, ['changed field Client', 'Acme', 'Globex']],
      ['set_recurrence', { detail: { kind: 'recurrence', recurrence: null } }, ['stopped repeating the task', null, null]],
      ['spawn_occurrence', { detail: { kind: 'occurrence', ref: 'TASK-9', dueDate: '2026-11-20' } }, ['created the next occurrence', null, 'TASK-9, due Nov 20, 2026']],
      ['add_attachment', { detail: { kind: 'attachment', attachmentId: `${ID}06`, name: 'note.pdf' } }, ['attached', null, 'note.pdf']],
      ['remove_attachment', { detail: { kind: 'attachment', attachmentId: `${ID}06`, name: 'note.pdf' } }, ['removed the attachment', null, 'note.pdf']],
      ['add_link', { detail: { kind: 'link', linkId: `${ID}07`, relation: 'blocked_by', otherKind: 'task', ref: 'TASK-3' } }, ['now waits on', null, 'TASK-3']],
      ['add_link', { detail: { kind: 'link', linkId: `${ID}07`, relation: 'blocks', otherKind: 'task', ref: 'TASK-3' } }, ['now blocks', null, 'TASK-3']],
      ['add_link', { detail: { kind: 'link', linkId: `${ID}07`, relation: 'related', otherKind: 'task', ref: 'TASK-3' } }, ['linked to', null, 'TASK-3']],
      ['remove_link', { detail: { kind: 'link', linkId: `${ID}07`, relation: 'related', otherKind: 'task', ref: 'TASK-3' } }, ['removed the link to', null, 'TASK-3']],
      ['add_reminder', {}, ['scheduled a reminder', null, null]],
      ['archive_task', {}, ['archived the task', null, null]],
      ['restore_task', {}, ['restored the task', null, null]],
      ['move_tasks', {}, ['moved the task to another list', null, null]],
      ['undo_move_tasks', {}, ['undid the list move', null, null]],
      ['set_task_parent', {}, ['changed parent task', null, null]],
      ['reorder_task', {}, ['changed the task position', null, null]],
      ['update_task', {}, ['updated the task', null, null]],
      ['set_field_value', {}, ['updated the task', null, null]],
    ];

    for (const [operation, overrides, expected] of cases) {
      expect(rows(activityPhrases(entry(operation, overrides), LOOKUP)), `${operation} ${JSON.stringify(overrides)}`).toEqual([expected]);
    }
  });

  it('[web-api:activity-presenter] the removal of a reminder by an agent becomes its own line', () => {
    expect(rows(activityPhrases(entry('remove_reminder'), LOOKUP))).toEqual([['removed a reminder', null, null]]);
  });

  it('[web-api:activity-presenter] the comment and the batch without a field make no line', () => {
    expect(activityPhrases(entry('add_comment'), LOOKUP)).toEqual([]);
    expect(activityPhrases(entry('bulk_update_tasks'), LOOKUP)).toEqual([]);
    expect(activityPhrases(entry('undo_bulk_update_tasks'), LOOKUP)).toEqual([]);
  });

  it('[web-api:activity-presenter] one line per changed field, with its position, and the sentence changes on the session undo and on the batch undo', () => {
    const changes = [
      { field: 'statusId', from: 'todo', to: 'done' },
      { field: 'priority', from: null, to: 'high' },
      { field: 'descriptionMd', from: 'a', to: 'b' },
      { field: 'assigneeActorId', from: 'nobody', to: 'ana' },
    ];

    const change = activityPhrases(entry('update_task', { changes }), LOOKUP);
    expect(change.map(({ changeIndex }) => changeIndex)).toEqual([0, 1, 2, 3]);
    expect(rows(change)).toEqual([
      ['changed status', 'To do', 'Done'],
      ['changed priority', 'No priority', 'High'],
      ['edited the description', null, null],
      ['changed assignee', 'Unknown actor', 'Ana'],
    ]);
    expect(rows(activityPhrases(entry('undo_session', { changes }), LOOKUP)).map(([action]) => action)).toEqual([
      'undid the period change to status',
      'undid the period change to priority',
      'restored the description',
      'undid the period change to assignee',
    ]);
    expect(rows(activityPhrases(entry('undo_bulk_update_tasks', { changes: changes.slice(0, 1) }), LOOKUP)).map(([action]) => action)).toEqual([
      'undid the bulk change to status',
    ]);
  });
});
