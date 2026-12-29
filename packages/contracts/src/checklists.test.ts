import { describe, expect, it } from 'vitest';
import {
  ActivityEntry,
  AddChecklistItemInput,
  CHECKLIST_ITEM_MAX,
  CHECKLIST_OPERATIONS,
  CHECKLIST_TITLE_MAX,
  Checklist,
  CreateChecklistInput,
  DOMAIN_RESOURCES,
  DeleteChecklistResponse,
  ListChecklistsOutput,
  RenameChecklistInput,
  ReorderChecklistItemsInput,
  TaskSearchResult,
  TaskSummary,
  UpdateChecklistItemInput,
} from './index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const CHECKLIST = '019a0000-0000-7000-8000-000000007001';
const ITEM = '019a0000-0000-7000-8000-000000007101';
const ITEM_2 = '019a0000-0000-7000-8000-000000007102';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

const SUMMARY = {
  id: ID,
  ref: 'TASK-1',
  title: 'Review it',
  listId: ID,
  parentTaskId: null,
  statusId: ID,
  statusGroup: 'active',
  priority: null,
  taskType: 'task',
  startDate: null,
  dueDate: null,
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a0',
  revision: 1,
  updatedByActorId: null,
  updatedAt: '2026-11-07T12:00:00.000Z',
  subtasks: { total: 0, closed: 0 },
  tags: [],
  checklist: { total: 5, closed: 2 },
  fields: {},
  blockedBy: 0,
  blocking: 0,
};

const without = (value: Record<string, unknown>, field: string) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
const SEARCH_RESULT = { ...without(SUMMARY, 'position'), score: 0.5, snippet: null };

describe('checklist contracts', () => {
  it('[contracts:checklists] title of 1 to 200 and item of 1 to 500, with no leading or trailing spaces', () => {
    expect(CHECKLIST_TITLE_MAX).toBe(200);
    expect(CHECKLIST_ITEM_MAX).toBe(500);
    for (const schema of [CreateChecklistInput, RenameChecklistInput]) {
      expect(schema.parse({ title: '  Review  ' })).toEqual({ title: 'Review' });
      expect(schema.safeParse({ title: '' }).success).toBe(false);
      expect(schema.safeParse({ title: '   ' }).success).toBe(false);
      expect(schema.safeParse({ title: 'a'.repeat(CHECKLIST_TITLE_MAX) }).success).toBe(true);
      expect(schema.safeParse({ title: 'a'.repeat(CHECKLIST_TITLE_MAX + 1) }).success).toBe(false);
      expect(schema.safeParse({}).success).toBe(false);
    }
    expect(AddChecklistItemInput.parse({ text: '  step  ' })).toEqual({ text: 'step' });
    expect(AddChecklistItemInput.safeParse({ text: ' ' }).success).toBe(false);
    expect(AddChecklistItemInput.safeParse({ text: 'a'.repeat(CHECKLIST_ITEM_MAX) }).success).toBe(true);
    expect(AddChecklistItemInput.safeParse({ text: 'a'.repeat(CHECKLIST_ITEM_MAX + 1) }).success).toBe(false);
  });

  it('[contracts:checklists] the item change request with no text nor mark is refused; with either one, it is valid', () => {
    expect(UpdateChecklistItemInput.safeParse({}).success).toBe(false);
    expect(UpdateChecklistItemInput.safeParse({ text: undefined, done: undefined }).success).toBe(false);
    expect(UpdateChecklistItemInput.parse({ done: false })).toEqual({ done: false });
    expect(UpdateChecklistItemInput.parse({ text: ' new ' })).toEqual({ text: 'new' });
    expect(UpdateChecklistItemInput.safeParse({ text: '', done: true }).success).toBe(false);
  });

  it('[contracts:checklists] the checklist carries its items in order; the new order is a list of ids', () => {
    const checklist = { id: CHECKLIST, title: 'Review', items: [{ id: ITEM, text: 'a', done: false }, { id: ITEM_2, text: 'b', done: true }] };
    expect(Checklist.parse(checklist)).toEqual(checklist);
    expect(Checklist.safeParse({ ...checklist, items: [{ id: ITEM, text: 'a' }] }).success).toBe(false);
    expect(ListChecklistsOutput.parse({ taskId: ID, items: [checklist] }).items).toHaveLength(1);
    expect(ListChecklistsOutput.safeParse({ items: [] }).success).toBe(false);
    expect(ReorderChecklistItemsInput.parse({ itemIds: [ITEM_2, ITEM] }).itemIds).toEqual([ITEM_2, ITEM]);
    expect(ReorderChecklistItemsInput.safeParse({ itemIds: ['x'] }).success).toBe(false);
    expect(DeleteChecklistResponse.parse({ id: CHECKLIST })).toEqual({ id: CHECKLIST });
  });

  it('[contracts:checklists] checklist is required in the summary and in the search, with non-negative integers', () => {
    expect(TaskSummary.parse(SUMMARY).checklist).toEqual({ total: 5, closed: 2 });
    expect(TaskSummary.safeParse(without(SUMMARY, 'checklist')).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, checklist: { total: -1, closed: 0 } }).success).toBe(false);
    expect(TaskSummary.safeParse({ ...SUMMARY, checklist: { total: 1.5, closed: 0 } }).success).toBe(false);
    expect(TaskSearchResult.parse(SEARCH_RESULT).checklist).toEqual({ total: 5, closed: 2 });
    expect(TaskSearchResult.safeParse(without(SEARCH_RESULT, 'checklist')).success).toBe(false);
  });

  it('[contracts:checklists] the activity detail has the checklist variant and refuses an incomplete one', () => {
    const entry = {
      id: ID,
      operation: 'rename_checklist',
      revision: null,
      createdAt: '2026-11-07T12:00:00.000Z',
      actor: { id: ACTOR, kind: 'user', name: 'Dev' },
      session: null,
      changes: [],
      detail: { kind: 'checklist', checklistId: CHECKLIST, title: 'New', text: null, previousTitle: 'Old', previousText: null, done: null },
    };
    expect(ActivityEntry.parse(entry).detail).toEqual(entry.detail);
    expect(ActivityEntry.safeParse({ ...entry, detail: { kind: 'checklist', checklistId: CHECKLIST, title: 'New' } }).success).toBe(false);
    expect(ActivityEntry.safeParse({ ...entry, detail: { ...entry.detail, checklistId: 'x' } }).success).toBe(false);
  });

  it('[contracts:checklists] the seven operations and the two not_found resources', () => {
    expect(CHECKLIST_OPERATIONS).toEqual([
      'create_checklist',
      'rename_checklist',
      'delete_checklist',
      'add_checklist_item',
      'update_checklist_item',
      'delete_checklist_item',
      'reorder_checklist_items',
    ]);
    expect(DOMAIN_RESOURCES).toContain('checklist');
    expect(DOMAIN_RESOURCES).toContain('checklist_item');
  });
});
