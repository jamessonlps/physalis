import './zod-runtime.ts';
import { z } from 'zod';
import { AiProviderId } from './ai.ts';
import { ActorKind, StatusGroup } from './enums.ts';
import { FieldType } from './fields.ts';
import {
  FILTER_FIELD_PREFIX,
  FILTER_MAX_DEPTH,
  FILTER_NATIVE_FIELDS,
  FILTER_NODES_MAX,
  FILTER_OPERATORS,
  FILTER_TEXT_MAX,
  FILTER_VALUES_MAX,
  FilterGroup,
  type FilterCombinator,
  type FilterFieldId,
  type FilterOperator,
  type FilterValue,
} from './filters.ts';
import { ActorId, FieldId, FieldOptionId, SpaceId, StatusId, TagId } from './ids.ts';
import { IsoDate, TaskType, TITLE_MAX_LENGTH } from './tasks.ts';

export const AI_DESCRIPTION_MAX = 8000;
export const AI_SUBTASKS_MAX = 8;
export const AI_PHRASE_MAX = 300;

export const AI_CONTEXT_DESCRIPTION_CHARS = 4000;
export const AI_CONTEXT_COMMENTS = 10;
export const AI_CONTEXT_COMMENT_CHARS = 500;
export const AI_CONTEXT_SUBTASKS = 50;
export const AI_CONTEXT_CHECKLIST_ITEMS = 50;
export const AI_CONTEXT_CHECKLIST_ITEM_CHARS = 200;
export const AI_CONTEXT_TAGS = 100;
export const AI_CONTEXT_PEOPLE = 100;
export const AI_CONTEXT_FIELDS = 30;
export const AI_CONTEXT_FIELD_OPTIONS = 50;
export const AI_CONTEXT_STATUSES = 50;

const Name = z.string().min(1);

export const AiTaskContext = z.strictObject({
  spaceId: SpaceId,
  localOnly: z.boolean(),
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  taskType: TaskType,
  description: z.string().max(AI_CONTEXT_DESCRIPTION_CHARS),
  parentTitle: z.string().min(1).max(TITLE_MAX_LENGTH).nullable(),
  subtasks: z.array(z.string().min(1).max(TITLE_MAX_LENGTH)).max(AI_CONTEXT_SUBTASKS),
  checklist: z.array(z.string().min(1).max(AI_CONTEXT_CHECKLIST_ITEM_CHARS)).max(AI_CONTEXT_CHECKLIST_ITEMS),
  comments: z.array(z.string().min(1).max(AI_CONTEXT_COMMENT_CHARS)).max(AI_CONTEXT_COMMENTS),
  counts: z.strictObject({
    subtasks: z.number().int().nonnegative(),
    checklist: z.number().int().nonnegative(),
    comments: z.number().int().nonnegative(),
  }),
});
export type AiTaskContext = z.infer<typeof AiTaskContext>;

const ContextField = z.strictObject({
  id: FieldId,
  name: Name,
  type: FieldType,
  options: z.array(z.strictObject({ id: FieldOptionId, label: Name })).max(AI_CONTEXT_FIELD_OPTIONS),
});

export const AiListContext = z.strictObject({
  spaceId: SpaceId,
  localOnly: z.boolean(),
  fields: z.array(ContextField).max(AI_CONTEXT_FIELDS),
  statuses: z.array(z.strictObject({ id: StatusId, name: Name, group: StatusGroup })).max(AI_CONTEXT_STATUSES),
  people: z.array(z.strictObject({ id: ActorId, name: Name, kind: ActorKind, isSelf: z.boolean() })).max(AI_CONTEXT_PEOPLE),
  tags: z.array(z.strictObject({ id: TagId, name: Name })).max(AI_CONTEXT_TAGS),
});
export type AiListContext = z.infer<typeof AiListContext>;

export const AI_BASIS_KINDS = ['title', 'parent', 'description', 'subtasks', 'checklist', 'comments', 'fields', 'people', 'tags'] as const;
export const AiBasisKind = z.enum(AI_BASIS_KINDS);
export type AiBasisKind = z.infer<typeof AiBasisKind>;

export const AiBasisItem = z.strictObject({ kind: AiBasisKind, count: z.number().int().nonnegative().nullable() });
export type AiBasisItem = z.infer<typeof AiBasisItem>;

export const AiTaskInput = z.strictObject({});
export type AiTaskInput = z.infer<typeof AiTaskInput>;

export const AiFilterInput = z.strictObject({
  phrase: z.string().trim().min(1).max(AI_PHRASE_MAX),
  today: IsoDate,
});
export type AiFilterInput = z.infer<typeof AiFilterInput>;

export type FilterDraftCondition = { field: FilterFieldId; operator: FilterOperator; value: FilterValue };
export type FilterDraftGroup = { combinator: FilterCombinator; children: FilterDraftNode[] };
export type FilterDraftNode = FilterDraftCondition | FilterDraftGroup;

const DraftField = z.union([z.enum(FILTER_NATIVE_FIELDS), z.templateLiteral([FILTER_FIELD_PREFIX, z.uuid()])]);
const DraftValue = z.union([z.array(z.string().max(FILTER_TEXT_MAX)).max(FILTER_VALUES_MAX), z.string().max(FILTER_TEXT_MAX), z.number(), z.null()]);

const DraftCondition: z.ZodType<FilterDraftCondition> = z.strictObject({
  field: DraftField,
  operator: z.enum(FILTER_OPERATORS),
  value: DraftValue,
});

const DraftGroup: z.ZodType<FilterDraftGroup> = z.strictObject({
  combinator: z.enum(['and', 'or']),
  children: z.array(z.lazy(() => DraftNode)).max(FILTER_NODES_MAX),
});

const DraftNode: z.ZodType<FilterDraftNode> = z.union([DraftGroup, DraftCondition]);

export function filterDraftDepth(group: FilterDraftGroup): number {
  let depth = 0;
  for (const child of group.children) {
    if ('children' in child) depth = Math.max(depth, filterDraftDepth(child) + 1);
  }
  return depth;
}

export const FilterDraft: z.ZodType<FilterDraftGroup> = DraftGroup.refine((group) => filterDraftDepth(group) <= FILTER_MAX_DEPTH, {
  message: 'filter_too_deep',
});
export type FilterDraft = FilterDraftGroup;

const Origin = { provider: AiProviderId, model: z.string().min(1) } as const;

export const AiDescriptionPreview = z.strictObject({
  markdown: z.string().min(1).max(AI_DESCRIPTION_MAX),
  basis: z.array(AiBasisItem),
  ...Origin,
});
export type AiDescriptionPreview = z.infer<typeof AiDescriptionPreview>;

export const AiSubtasksPreview = z.strictObject({
  titles: z.array(z.string().min(1).max(TITLE_MAX_LENGTH)).max(AI_SUBTASKS_MAX),
  basis: z.array(AiBasisItem),
  ...Origin,
});
export type AiSubtasksPreview = z.infer<typeof AiSubtasksPreview>;

export const AiFilterPreview = z.strictObject({
  filter: FilterGroup.nullable(),
  basis: z.array(AiBasisItem),
  ...Origin,
});
export type AiFilterPreview = z.infer<typeof AiFilterPreview>;
