import { ChecklistId, ChecklistItemId, FieldId, TagId, TaskId } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  nextTagIds,
  normalizeAgentSetTaskFieldsInput,
  normalizeAgentSetTaskParentInput,
  normalizeAgentSetTaskTagsInput,
  normalizeAgentUpdateChecklistInput,
  resolveChecklist,
} from './agent-content.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const TASK = TaskId.parse('019a0000-0000-7000-8000-000000005001');
const OTHER = TaskId.parse('019a0000-0000-7000-8000-000000005002');
const FIELD = FieldId.parse('019a0000-0000-7000-8000-000000005003');
const CHECKLIST = ChecklistId.parse('019a0000-0000-7000-8000-000000005004');
const CHECKLIST_B = ChecklistId.parse('019a0000-0000-7000-8000-000000005005');
const CHECKLIST_C = ChecklistId.parse('019a0000-0000-7000-8000-00000000500a');
const CHECKLIST_D = ChecklistId.parse('019a0000-0000-7000-8000-00000000500b');
const ITEM = ChecklistItemId.parse('019a0000-0000-7000-8000-000000005006');
const TAG_A = TagId.parse('019a0000-0000-7000-8000-000000005007');
const TAG_B = TagId.parse('019a0000-0000-7000-8000-000000005008');
const TAG_C = TagId.parse('019a0000-0000-7000-8000-000000005009');

function issuesOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:agent-content-domain] normalization of the content edit requests', () => {
  it('tags: names in NFC, no repeats (case-insensitive), in order; what goes into the hash has everything filled in', () => {
    const composed = 'Café';
    expect(normalizeAgentSetTaskTagsInput(TASK, { expectedRevision: 2, add: ['Urgent', 'urgent', composed], remove: ['Old', 'OLD'] })).toEqual({
      taskId: TASK,
      expectedRevision: 2,
      add: ['Urgent', 'Café'],
      remove: ['Old'],
    });
    expect(normalizeAgentSetTaskTagsInput(TASK, { expectedRevision: 2, remove: ['x'] })).toMatchObject({ add: [], remove: ['x'] });
  });

  it('tags: no name at all is empty_changes, a name in both add and remove is tag_in_add_and_remove at remove[i], NUL and an invalid task are refused', () => {
    expect(issuesOf(() => normalizeAgentSetTaskTagsInput(TASK, { expectedRevision: 2 }))).toEqual([{ path: [], code: 'empty_changes' }]);
    expect(issuesOf(() => normalizeAgentSetTaskTagsInput(TASK, { expectedRevision: 2, add: ['a', 'B'], remove: ['c', 'b'] }))).toEqual([{ path: ['remove', 1], code: 'tag_in_add_and_remove' }]);
    expect(issuesOf(() => normalizeAgentSetTaskTagsInput(TASK, { expectedRevision: 2, add: ['a\u0000'] }))).toEqual([{ path: ['add', 0], code: 'invalid_character' }]);
    expect(issuesOf(() => normalizeAgentSetTaskTagsInput('TASK-1', { expectedRevision: 2, add: ['a'] }))).toEqual([expect.objectContaining({ path: ['taskId'] })]);
  });

  it('tags: the added ones go to the end in order, the removed ones are gone, and an existing one is not repeated', () => {
    expect(nextTagIds([TAG_A, TAG_B], [TAG_C, TAG_A], new Set([TAG_B]))).toEqual([TAG_A, TAG_C]);
    expect(nextTagIds([], [TAG_A], new Set())).toEqual([TAG_A]);
    expect(nextTagIds([TAG_A], [], new Set())).toEqual([TAG_A]);
  });

  it('fields: keeps the values, null included, and refuses a repeated field in values[i].fieldId', () => {
    expect(normalizeAgentSetTaskFieldsInput(TASK, { expectedRevision: 3, values: [{ fieldId: FIELD, value: null }] })).toEqual({
      taskId: TASK,
      expectedRevision: 3,
      changes: [{ fieldId: FIELD, value: null }],
    });
    expect(
      issuesOf(() =>
        normalizeAgentSetTaskFieldsInput(TASK, {
          expectedRevision: 3,
          values: [
            { fieldId: FIELD, value: 'a' },
            { fieldId: FIELD, value: 'b' },
          ],
        }),
      ),
    ).toEqual([{ path: ['values', 1, 'fieldId'], code: 'duplicate_field' }]);
  });

  it('checklist: the four operations normalized (NFC, trimmed), with the checklist by id or by name, and the database size after NFC is checked at ops[i]', () => {
    expect(
      normalizeAgentUpdateChecklistInput(TASK, {
        expectedRevision: 2,
        ops: [
          { op: 'create_checklist', name: 'Plan' },
          { op: 'add_item', checklistName: 'Plan', text: 'First' },
          { op: 'add_item', checklistId: CHECKLIST, text: 'Second' },
          { op: 'rename_item', itemId: ITEM, text: 'New' },
          { op: 'set_item_checked', itemId: ITEM, checked: true },
        ],
      }),
    ).toEqual({
      taskId: TASK,
      expectedRevision: 2,
      ops: [
        { op: 'create_checklist', name: 'Plan' },
        { op: 'add_item', checklistId: null, checklistName: 'Plan', text: 'First' },
        { op: 'add_item', checklistId: CHECKLIST, checklistName: null, text: 'Second' },
        { op: 'rename_item', itemId: ITEM, text: 'New' },
        { op: 'set_item_checked', itemId: ITEM, checked: true },
      ],
    });
    expect(
      issuesOf(() =>
        normalizeAgentUpdateChecklistInput(TASK, {
          expectedRevision: 2,
          ops: [
            { op: 'create_checklist', name: 'a\u0000' },
            { op: 'add_item', checklistName: 'b\u0000', text: 'c\u0000' },
            { op: 'rename_item', itemId: ITEM, text: 'd\u0000' },
          ],
        }),
      ),
    ).toEqual([
      { path: ['ops', 0, 'name'], code: 'invalid_character' },
      { path: ['ops', 1, 'checklistName'], code: 'invalid_character' },
      { path: ['ops', 1, 'text'], code: 'invalid_character' },
      { path: ['ops', 2, 'text'], code: 'invalid_character' },
    ]);
  });

  it('checklist: the add_item title finds the checklist case-insensitively, and the id only if it belongs to the task; a repeated title is ambiguous', () => {
    const lists = [
      { id: CHECKLIST, title: 'Plan' },
      { id: CHECKLIST_B, title: 'Another' },
    ];
    expect(resolveChecklist(lists, { checklistId: null, checklistName: 'PLAN' }, 0)).toEqual({ ok: true, checklist: lists[0] });
    expect(resolveChecklist(lists, { checklistId: CHECKLIST_B, checklistName: null }, 0)).toEqual({ ok: true, checklist: lists[1] });
    expect(resolveChecklist(lists, { checklistId: CHECKLIST_C, checklistName: null }, 3)).toEqual({
      ok: false,
      issue: { path: ['ops', 3, 'checklistId'], code: 'unknown_checklist' },
    });
    expect(resolveChecklist(lists, { checklistId: null, checklistName: null }, 0)).toEqual({ ok: false, issue: { path: ['ops', 0, 'checklistName'], code: 'unknown_checklist' } });
    expect(resolveChecklist(lists, { checklistId: null, checklistName: 'None' }, 1)).toEqual({ ok: false, issue: { path: ['ops', 1, 'checklistName'], code: 'unknown_checklist' } });
    expect(resolveChecklist([...lists, { id: CHECKLIST_D, title: 'plan' }], { checklistId: null, checklistName: 'Plan' }, 2)).toEqual({
      ok: false,
      issue: { path: ['ops', 2, 'checklistName'], code: 'ambiguous_checklist' },
    });
  });

  it('parent: the new parent or null, and the task as its own parent is parent_is_self', () => {
    expect(normalizeAgentSetTaskParentInput(TASK, { expectedRevision: 2, parentTaskId: OTHER })).toEqual({ taskId: TASK, expectedRevision: 2, parentTaskId: OTHER });
    expect(normalizeAgentSetTaskParentInput(TASK, { expectedRevision: 2, parentTaskId: null }).parentTaskId).toBeNull();
    expect(issuesOf(() => normalizeAgentSetTaskParentInput(TASK, { expectedRevision: 2, parentTaskId: TASK }))).toEqual([{ path: ['parentTaskId'], code: 'parent_is_self' }]);
  });
});
