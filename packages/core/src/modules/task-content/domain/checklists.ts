import {
  AddChecklistItemInput,
  CHECKLIST_ITEM_MAX,
  CHECKLIST_TITLE_MAX,
  ChecklistId,
  ChecklistItemId,
  CreateChecklistInput,
  RenameChecklistInput,
  ReorderChecklistItemsInput,
  TaskId,
  UpdateChecklistItemFields,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { positionAfter } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_CHECKLIST_OPERATION = 'create_checklist';
export const RENAME_CHECKLIST_OPERATION = 'rename_checklist';
export const DELETE_CHECKLIST_OPERATION = 'delete_checklist';
export const ADD_CHECKLIST_ITEM_OPERATION = 'add_checklist_item';
export const UPDATE_CHECKLIST_ITEM_OPERATION = 'update_checklist_item';
export const DELETE_CHECKLIST_ITEM_OPERATION = 'delete_checklist_item';
export const REORDER_CHECKLIST_ITEMS_OPERATION = 'reorder_checklist_items';

export type NormalizedCreateChecklist = { readonly taskId: TaskId; readonly title: string };
export type NormalizedRenameChecklist = { readonly checklistId: ChecklistId; readonly title: string };
export type NormalizedDeleteChecklist = { readonly checklistId: ChecklistId };
export type NormalizedAddChecklistItem = { readonly checklistId: ChecklistId; readonly text: string };
export type NormalizedUpdateChecklistItem = {
  readonly checklistId: ChecklistId;
  readonly itemId: ChecklistItemId;
  readonly text: string | null;
  readonly done: boolean | null;
};
export type NormalizedDeleteChecklistItem = { readonly checklistId: ChecklistId; readonly itemId: ChecklistItemId };
export type NormalizedReorderChecklistItems = { readonly checklistId: ChecklistId; readonly itemIds: readonly ChecklistItemId[] };

function normalizeLimited(value: string, path: string, max: number): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(value, [path], max, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function normalizeChecklistTitle(title: string): string {
  return normalizeLimited(title, 'title', CHECKLIST_TITLE_MAX).trim();
}

export function normalizeChecklistItemText(text: string): string {
  return normalizeLimited(text, 'text', CHECKLIST_ITEM_MAX).trim();
}

function parseChecklist(checklistId: unknown): ChecklistId {
  return parseOrFail(ChecklistId, checklistId, ['checklistId']);
}

function parseItem(itemId: unknown): ChecklistItemId {
  return parseOrFail(ChecklistItemId, itemId, ['itemId']);
}

export function normalizeCreateChecklistInput(taskId: unknown, value: unknown): NormalizedCreateChecklist {
  const task = parseOrFail(TaskId, taskId, ['taskId']);
  return { taskId: task, title: normalizeChecklistTitle(parseOrFail(CreateChecklistInput, value).title) };
}

export function normalizeRenameChecklistInput(checklistId: unknown, value: unknown): NormalizedRenameChecklist {
  const id = parseChecklist(checklistId);
  return { checklistId: id, title: normalizeChecklistTitle(parseOrFail(RenameChecklistInput, value).title) };
}

export function normalizeDeleteChecklistInput(checklistId: unknown): NormalizedDeleteChecklist {
  return { checklistId: parseChecklist(checklistId) };
}

export function normalizeAddChecklistItemInput(checklistId: unknown, value: unknown): NormalizedAddChecklistItem {
  const id = parseChecklist(checklistId);
  return { checklistId: id, text: normalizeChecklistItemText(parseOrFail(AddChecklistItemInput, value).text) };
}

export function normalizeUpdateChecklistItemInput(checklistId: unknown, itemId: unknown, value: unknown): NormalizedUpdateChecklistItem {
  const checklist = parseChecklist(checklistId);
  const item = parseItem(itemId);
  const parsed = parseOrFail(UpdateChecklistItemFields, value);
  if (parsed.text === undefined && parsed.done === undefined) {
    throw new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
  }
  return {
    checklistId: checklist,
    itemId: item,
    text: parsed.text === undefined ? null : normalizeChecklistItemText(parsed.text),
    done: parsed.done ?? null,
  };
}

export function normalizeDeleteChecklistItemInput(checklistId: unknown, itemId: unknown): NormalizedDeleteChecklistItem {
  return { checklistId: parseChecklist(checklistId), itemId: parseItem(itemId) };
}

export function normalizeReorderChecklistItemsInput(checklistId: unknown, value: unknown): NormalizedReorderChecklistItems {
  const id = parseChecklist(checklistId);
  return { checklistId: id, itemIds: parseOrFail(ReorderChecklistItemsInput, value).itemIds };
}

export function isExactPermutation(current: readonly string[], requested: readonly string[]): boolean {
  if (current.length !== requested.length) return false;
  const currentSet = new Set(current);
  const requestedSet = new Set(requested);
  return requestedSet.size === requested.length && requested.every((id) => currentSet.has(id));
}

export function isSameOrder(current: readonly string[], requested: readonly string[]): boolean {
  return current.length === requested.length && current.every((id, index) => id === requested[index]);
}

export function orderMismatch(): DomainFailure {
  return new DomainFailure(validation([{ path: ['itemIds'], code: 'order_mismatch' }]));
}

export interface ItemPosition {
  readonly id: ChecklistItemId;
  readonly position: string;
}

export function freshItemPositions(itemIds: readonly ChecklistItemId[]): ItemPosition[] {
  let previous: string | null = null;
  return itemIds.map((id) => {
    previous = positionAfter(previous);
    return { id, position: previous };
  });
}
