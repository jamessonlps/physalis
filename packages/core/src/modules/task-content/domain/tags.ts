import {
  CreateTagInput,
  SetTaskTagsInput,
  TagId,
  TAG_NAME_MAX,
  TaskId,
  UpdateTagFields,
  validation,
  type CategoryColor,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_TAG_OPERATION = 'create_tag';
export const UPDATE_TAG_OPERATION = 'update_tag';
export const DELETE_TAG_OPERATION = 'delete_tag';
export const SET_TASK_TAGS_OPERATION = 'set_task_tags';
export const ADD_TAG_OPERATION = 'add_tag';
export const REMOVE_TAG_OPERATION = 'remove_tag';

export type NormalizedCreateTag = { readonly name: string; readonly color: CategoryColor };
export type NormalizedUpdateTag = { readonly tagId: TagId; readonly name: string | null; readonly color: CategoryColor | null };
export type NormalizedDeleteTag = { readonly tagId: TagId };
export type NormalizedSetTaskTags = { readonly taskId: TaskId; readonly tagIds: readonly TagId[] };

export function normalizeTagName(name: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(name, ['name'], TAG_NAME_MAX, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function normalizeCreateTagInput(value: unknown): NormalizedCreateTag {
  const parsed = parseOrFail(CreateTagInput, value);
  return { name: normalizeTagName(parsed.name), color: parsed.color };
}

export function normalizeUpdateTagInput(tagId: unknown, value: unknown): NormalizedUpdateTag {
  const id = parseOrFail(TagId, tagId, ['tagId']);
  const parsed = parseOrFail(UpdateTagFields, value);
  if (parsed.name === undefined && parsed.color === undefined) {
    throw new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
  }
  return { tagId: id, name: parsed.name === undefined ? null : normalizeTagName(parsed.name), color: parsed.color ?? null };
}

export function normalizeDeleteTagInput(tagId: unknown): NormalizedDeleteTag {
  return { tagId: parseOrFail(TagId, tagId, ['tagId']) };
}

export function normalizeSetTaskTagsInput(taskId: unknown, value: unknown): NormalizedSetTaskTags {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(SetTaskTagsInput, value);
  return { taskId: id, tagIds: [...new Set(parsed.tagIds)] };
}

export interface TagSetDiff {
  readonly added: readonly TagId[];
  readonly removed: readonly TagId[];
  readonly reordered: boolean;
}

export function diffTagSets(current: readonly TagId[], next: readonly TagId[]): TagSetDiff {
  const currentSet = new Set(current);
  const nextSet = new Set(next);
  const keptCurrent = current.filter((id) => nextSet.has(id));
  const keptNext = next.filter((id) => currentSet.has(id));
  return {
    added: next.filter((id) => !currentSet.has(id)),
    removed: current.filter((id) => !nextSet.has(id)),
    reordered: keptCurrent.some((id, index) => id !== keptNext[index]),
  };
}
