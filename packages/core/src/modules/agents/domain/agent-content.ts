import {
  AgentSetTaskFieldsInput,
  AgentSetTaskTagsInput,
  AgentUpdateChecklistInput,
  AgentSetTaskParentInput,
  CHECKLIST_ITEM_MAX,
  CHECKLIST_TITLE_MAX,
  ChecklistId,
  ChecklistItemId,
  FieldId,
  TAG_NAME_MAX,
  TaskId,
  validation,
  type FieldValueInput,
  type TagId,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeSetTaskParentInput, type NormalizedSetTaskParent } from '../../tasks/domain/set-task-parent.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const UPDATE_CHECKLIST_OPERATION = 'update_checklist';

export type NormalizedAgentSetTaskTags = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
  readonly add: readonly string[];
  readonly remove: readonly string[];
};

export type NormalizedAgentSetTaskFields = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
  readonly changes: readonly { readonly fieldId: FieldId; readonly value: FieldValueInput }[];
};

export type NormalizedChecklistOp =
  | { readonly op: 'create_checklist'; readonly name: string }
  | { readonly op: 'add_item'; readonly checklistId: ChecklistId | null; readonly checklistName: string | null; readonly text: string }
  | { readonly op: 'rename_item'; readonly itemId: ChecklistItemId; readonly text: string }
  | { readonly op: 'set_item_checked'; readonly itemId: ChecklistItemId; readonly checked: boolean };

export type NormalizedAgentUpdateChecklist = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
  readonly ops: readonly NormalizedChecklistOp[];
};

export function nameKey(name: string): string {
  return name.toLowerCase();
}

function normalizedNames(key: 'add' | 'remove', names: readonly string[], issues: ValidationIssue[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  names.forEach((name, index) => {
    const normalized = normalizeText(name, [key, index], TAG_NAME_MAX, issues).trim();
    if (seen.has(nameKey(normalized))) return;
    seen.add(nameKey(normalized));
    result.push(normalized);
  });
  return result;
}

export function normalizeAgentSetTaskTagsInput(taskId: unknown, value: unknown): NormalizedAgentSetTaskTags {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(AgentSetTaskTagsInput, value);
  const issues: ValidationIssue[] = [];
  const add = normalizedNames('add', parsed.add ?? [], issues);
  const remove = normalizedNames('remove', parsed.remove ?? [], issues);
  if (issues.length === 0 && add.length + remove.length === 0) issues.push({ path: [], code: 'empty_changes' });
  const adding = new Set(add.map(nameKey));
  remove.forEach((name, index) => {
    if (adding.has(nameKey(name))) issues.push({ path: ['remove', index], code: 'tag_in_add_and_remove' });
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { taskId: id, expectedRevision: parsed.expectedRevision, add, remove };
}

export function nextTagIds(current: readonly TagId[], add: readonly TagId[], remove: ReadonlySet<TagId>): TagId[] {
  const kept = current.filter((id) => !remove.has(id));
  return [...kept, ...add.filter((id) => !current.includes(id))];
}

export function normalizeAgentSetTaskFieldsInput(taskId: unknown, value: unknown): NormalizedAgentSetTaskFields {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(AgentSetTaskFieldsInput, value);
  const seen = new Set<string>();
  const issues: ValidationIssue[] = [];
  parsed.values.forEach((change, index) => {
    if (seen.has(change.fieldId)) issues.push({ path: ['values', index, 'fieldId'], code: 'duplicate_field' });
    seen.add(change.fieldId);
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { taskId: id, expectedRevision: parsed.expectedRevision, changes: parsed.values.map(({ fieldId, value: next }) => ({ fieldId, value: next })) };
}

function limited(value: string, path: readonly (string | number)[], max: number, issues: ValidationIssue[]): string {
  return normalizeText(value, path, max, issues).trim();
}

export function normalizeAgentUpdateChecklistInput(taskId: unknown, value: unknown): NormalizedAgentUpdateChecklist {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(AgentUpdateChecklistInput, value);
  const issues: ValidationIssue[] = [];
  const ops = parsed.ops.map((op, index): NormalizedChecklistOp => {
    switch (op.op) {
      case 'create_checklist':
        return { op: op.op, name: limited(op.name, ['ops', index, 'name'], CHECKLIST_TITLE_MAX, issues) };
      case 'add_item':
        return {
          op: op.op,
          checklistId: op.checklistId ?? null,
          checklistName: op.checklistName === undefined ? null : limited(op.checklistName, ['ops', index, 'checklistName'], CHECKLIST_TITLE_MAX, issues),
          text: limited(op.text, ['ops', index, 'text'], CHECKLIST_ITEM_MAX, issues),
        };
      case 'rename_item':
        return { op: op.op, itemId: op.itemId, text: limited(op.text, ['ops', index, 'text'], CHECKLIST_ITEM_MAX, issues) };
      case 'set_item_checked':
        return { op: op.op, itemId: op.itemId, checked: op.checked };
    }
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { taskId: id, expectedRevision: parsed.expectedRevision, ops };
}

export interface ChecklistRef {
  readonly id: ChecklistId;
  readonly title: string;
}

export type ChecklistResolution<Checklist extends ChecklistRef> = { readonly ok: true; readonly checklist: Checklist } | { readonly ok: false; readonly issue: ValidationIssue };

export function resolveChecklist<Checklist extends ChecklistRef>(
  checklists: readonly Checklist[],
  target: { readonly checklistId: ChecklistId | null; readonly checklistName: string | null },
  index: number,
): ChecklistResolution<Checklist> {
  if (target.checklistId !== null) {
    const found = checklists.find((checklist) => checklist.id === target.checklistId);
    return found === undefined ? { ok: false, issue: { path: ['ops', index, 'checklistId'], code: 'unknown_checklist' } } : { ok: true, checklist: found };
  }
  const wanted = nameKey(target.checklistName ?? '');
  const matches = checklists.filter((checklist) => nameKey(checklist.title) === wanted);
  const [first] = matches;
  if (first === undefined) return { ok: false, issue: { path: ['ops', index, 'checklistName'], code: 'unknown_checklist' } };
  if (matches.length > 1) return { ok: false, issue: { path: ['ops', index, 'checklistName'], code: 'ambiguous_checklist' } };
  return { ok: true, checklist: first };
}

export function normalizeAgentSetTaskParentInput(taskId: unknown, value: unknown): NormalizedSetTaskParent {
  const parsed = parseOrFail(AgentSetTaskParentInput, value);
  return normalizeSetTaskParentInput({ taskId, expectedRevision: parsed.expectedRevision, parentTaskId: parsed.parentTaskId });
}
