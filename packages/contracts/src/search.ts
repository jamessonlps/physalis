import './zod-runtime.ts';
import { z } from 'zod';
import { ChecklistProgress } from './checklists.ts';
import { Cursor } from './cursor.ts';
import { DocLocation } from './doc-location.ts';
import { STATUS_GROUPS, StatusGroup } from './enums.ts';
import { TaskFieldValues } from './field-values.ts';
import { ActorId, DocId, DocRef, ListId, StatusId, TaskId, TaskRef } from './ids.ts';
import { Tag } from './tags.ts';
import { IsoDate, IsoDateTime, TaskPriority, TaskType } from './tasks.ts';

export const SEARCH_LIMIT_MAX = 50;
export const SEARCH_LIMIT_DEFAULT = 20;
export const SEARCH_QUERY_MAX_LENGTH = 200;
export const SEARCH_LISTS_MAX = 50;

export const SearchFilterFields = {
  listIds: z.array(ListId).max(SEARCH_LISTS_MAX).optional(),
  statusGroups: z.array(StatusGroup).max(STATUS_GROUPS.length).optional(),
  updatedFrom: IsoDateTime.optional(),
  updatedTo: IsoDateTime.optional(),
};

export function isSearchPeriodOrdered(value: { updatedFrom?: string | undefined; updatedTo?: string | undefined }): boolean {
  if (value.updatedFrom === undefined || value.updatedTo === undefined) return true;
  return Date.parse(value.updatedFrom) <= Date.parse(value.updatedTo);
}

export const SEARCH_PERIOD_ORDER: { error: string; path: string[] } = { error: 'updatedFrom cannot be after updatedTo', path: ['updatedTo'] };

export const SearchTasksInput = z
  .object({
    q: z.string().trim().min(1).max(SEARCH_QUERY_MAX_LENGTH),
    limit: z.int().min(1).max(SEARCH_LIMIT_MAX).default(SEARCH_LIMIT_DEFAULT),
    cursor: Cursor.nullish(),
    ...SearchFilterFields,
  })
  .refine(isSearchPeriodOrdered, SEARCH_PERIOD_ORDER);
export type SearchTasksInput = z.input<typeof SearchTasksInput>;
export type ParsedSearchTasksInput = z.output<typeof SearchTasksInput>;

export const SnippetPart = z.object({ text: z.string(), match: z.boolean() });
export type SnippetPart = z.infer<typeof SnippetPart>;

export const TaskSearchResult = z.object({
  id: TaskId,
  ref: TaskRef,
  title: z.string(),
  listId: ListId,
  statusId: StatusId,
  parentTaskId: TaskId.nullable(),
  statusGroup: StatusGroup,
  priority: TaskPriority.nullable(),
  taskType: TaskType,
  startDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  assigneeActorId: ActorId.nullable(),
  estimateMinutes: z.int().nullable(),
  revision: z.int().min(1),
  updatedByActorId: ActorId.nullable(),
  updatedAt: IsoDateTime,
  subtasks: z.object({ total: z.int().min(0), closed: z.int().min(0) }),
  tags: z.array(Tag),
  checklist: ChecklistProgress,
  fields: TaskFieldValues,
  blockedBy: z.int().min(0),
  blocking: z.int().min(0),
  score: z.number().min(0),
  snippet: z.array(SnippetPart).nullable(),
});
export type TaskSearchResult = z.infer<typeof TaskSearchResult>;

export const SearchTasksPage = z.object({
  items: z.array(TaskSearchResult),
  nextCursor: z.string().nullable(),
});
export type SearchTasksPage = z.infer<typeof SearchTasksPage>;

export const SEARCH_KINDS = ['task', 'doc'] as const;
export const SearchKind = z.enum(SEARCH_KINDS);
export type SearchKind = z.infer<typeof SearchKind>;

export const SEARCH_LAYERS = ['lexical', 'semantic'] as const;
export const SearchLayer = z.enum(SEARCH_LAYERS);
export type SearchLayer = z.infer<typeof SearchLayer>;

export const SearchInput = z
  .object({
    q: z.string().trim().min(1).max(SEARCH_QUERY_MAX_LENGTH),
    limit: z.int().min(1).max(SEARCH_LIMIT_MAX).default(SEARCH_LIMIT_DEFAULT),
    cursor: Cursor.nullish(),
    ...SearchFilterFields,
    kinds: z.array(SearchKind).max(SEARCH_KINDS.length).optional(),
  })
  .refine(isSearchPeriodOrdered, SEARCH_PERIOD_ORDER);
export type SearchInput = z.input<typeof SearchInput>;
export type ParsedSearchInput = z.output<typeof SearchInput>;

const MatchedLayers = z.array(SearchLayer).max(SEARCH_LAYERS.length);

export const TaskSearchHit = TaskSearchResult.extend({ kind: z.literal('task'), matched: MatchedLayers });
export type TaskSearchHit = z.infer<typeof TaskSearchHit>;

export const DocSearchHit = z.object({
  kind: z.literal('doc'),
  id: DocId,
  ref: DocRef,
  title: z.string(),
  location: DocLocation,
  revision: z.int().min(1),
  updatedAt: IsoDateTime,
  score: z.number().min(0),
  matched: MatchedLayers,
  snippet: z.array(SnippetPart).nullable(),
});
export type DocSearchHit = z.infer<typeof DocSearchHit>;

export const SearchHit = z.discriminatedUnion('kind', [TaskSearchHit, DocSearchHit]);
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchPage = z.object({
  items: z.array(SearchHit),
  nextCursor: z.string().nullable(),
  degraded: z.boolean(),
  layers: z.array(SearchLayer).min(1).max(SEARCH_LAYERS.length),
});
export type SearchPage = z.infer<typeof SearchPage>;
