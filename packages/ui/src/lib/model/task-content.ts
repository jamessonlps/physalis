import { m } from '@physalis/i18n';
import type { Actor, CategoryColor } from '#lib/model/base';

export const TASK_SECTIONS = ['recurrence', 'tags', 'fields', 'checklists', 'reminders', 'comments'] as const;
export type TaskSection = (typeof TASK_SECTIONS)[number];

export interface Tag {
  id: string;
  name: string;
  color: CategoryColor;
}

export interface TagUsage extends Tag {
  taskCount: number;
}

export interface NewTagInput {
  name: string;
  color: CategoryColor;
}

export type CustomFieldType = 'text' | 'number' | 'date' | 'dropdown';

export const CUSTOM_FIELD_TYPES: readonly CustomFieldType[] = ['text', 'number', 'date', 'dropdown'];

export const CUSTOM_FIELD_TYPE_LABEL: Record<CustomFieldType, string> = {
  text: m.tasks.fieldText,
  number: m.tasks.fieldNumber,
  date: m.tasks.fieldDate,
  dropdown: m.tasks.fieldDropdown,
};

export interface CustomFieldOption {
  id: string;
  label: string;
  color: CategoryColor;
}

export interface CustomFieldDef {
  id: string;
  name: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
  listIds: string[];
}

export type CustomFieldData = string | number | null;

export interface CustomFieldUsage {
  field: CustomFieldDef;
  taskCount: number;
}

export interface CustomFieldDraft {
  name: string;
  type: CustomFieldType;
  options: CustomFieldOption[];
  listIds: string[];
}

export const NATIVE_FIELD_NAMES: readonly string[] = [
  m.tasks.nativeTitle,
  m.tasks.nativeDescription,
  m.tasks.nativeStatus,
  m.tasks.nativePriority,
  m.tasks.nativeType,
  m.tasks.nativeTaskType,
  m.tasks.nativeEstimate,
  m.tasks.nativeTimeEstimate,
  m.tasks.nativeAssignee,
  m.tasks.nativeAssignees,
  m.tasks.nativeStart,
  m.tasks.nativeStartDate,
  m.tasks.nativeDue,
  m.tasks.nativeDueDate,
  m.tasks.nativeTags,
  m.tasks.nativeTag,
];

function foldName(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

export function nativeFieldNameOf(name: string): string | null {
  const folded = foldName(name);
  return NATIVE_FIELD_NAMES.find((native) => foldName(native) === folded) ?? null;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskChecklist {
  id: string;
  title: string;
  items: ChecklistItem[];
}

export type ChecklistEdit =
  | { kind: 'rename'; title: string }
  | { kind: 'delete' }
  | { kind: 'add-item'; text: string }
  | { kind: 'toggle-item'; itemId: string; done: boolean }
  | { kind: 'rename-item'; itemId: string; text: string }
  | { kind: 'delete-item'; itemId: string }
  | { kind: 'reorder-items'; itemIds: string[] };

export type ChecklistChange = { kind: 'add'; title: string } | { kind: 'edit'; checklistId: string; edit: ChecklistEdit };

export function checklistProgress(checklists: readonly TaskChecklist[]): { total: number; closed: number } {
  const items = checklists.flatMap((checklist) => checklist.items);
  return { total: items.length, closed: items.filter((item) => item.done).length };
}

export interface Comment {
  id: string;
  author: Actor;
  at: string;
  bodyMd: string;
  editedAt: string | null;
  session: string | null;
}

export type CommentFilter = 'all' | 'comments' | 'activity';

export const COMMENT_FILTER_LABEL: Record<CommentFilter, string> = {
  all: m.tasks.filterAll,
  comments: m.tasks.filterComments,
  activity: m.tasks.filterActivity,
};
