import './zod-runtime.ts';
import { z } from 'zod';
import { ChecklistProgress } from './checklists.ts';
import { Cursor } from './cursor.ts';
import { ActorKind, STATUS_GROUPS, StatusGroup } from './enums.ts';
import { FieldType } from './fields.ts';
import { FilterGroup } from './filters.ts';
import { GithubOwner, GithubRepo, PullRequestNumber } from './github.ts';
import { TaskFieldValues } from './field-values.ts';
import { ActivityId, ActorId, AgentSessionId, AttachmentId, ChecklistId, DOC_REF_PATTERN, DocId, DocRef, FieldId, FolderId, LinkId, ListId, PullRequestId, SpaceId, StatusId, TagId, TASK_REF_PATTERN, TaskId, TaskRef } from './ids.ts';
import { LinkOtherKind, TaskLinkRelation } from './links.ts';
import { Recurrence } from './recurrence.ts';
import { isSearchPeriodOrdered, SEARCH_QUERY_MAX_LENGTH } from './search.ts';
import { CategoryColor, Tag, TAG_IDS_MAX } from './tags.ts';
import { IsoDate, IsoDateTime, TASK_CHANGE_FIELDS, TASK_PRIORITIES, TASK_TYPES, TaskPriority, TaskType } from './tasks.ts';

export const PAGE_LIMIT_MAX = 100;
export const PAGE_LIMIT_DEFAULT = 50;

export const MY_WORK_GROUP_LIMIT = 200;

export const SubtaskCounts = z.object({ total: z.int().min(0), closed: z.int().min(0) });
export type SubtaskCounts = z.infer<typeof SubtaskCounts>;

export const TaskSummary = z.object({
  id: TaskId,
  ref: TaskRef,
  title: z.string(),
  listId: ListId,
  parentTaskId: TaskId.nullable(),
  statusId: StatusId,
  statusGroup: StatusGroup,
  priority: TaskPriority.nullable(),
  taskType: TaskType,
  startDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  assigneeActorId: ActorId.nullable(),
  estimateMinutes: z.int().nullable(),
  position: z.string().min(1),
  revision: z.int().min(1),
  updatedByActorId: ActorId.nullable(),
  updatedAt: IsoDateTime,
  subtasks: SubtaskCounts,
  tags: z.array(Tag),
  checklist: ChecklistProgress,
  fields: TaskFieldValues,
  blockedBy: z.int().min(0),
  blocking: z.int().min(0),
});
export type TaskSummary = z.infer<typeof TaskSummary>;

export const HierarchyStatus = z.object({
  id: StatusId,
  name: z.string(),
  color: CategoryColor,
  group: StatusGroup,
  isDefault: z.boolean(),
});
export type HierarchyStatus = z.infer<typeof HierarchyStatus>;

export const HierarchyDoc = z.object({ id: DocId, ref: DocRef, title: z.string() });
export type HierarchyDoc = z.infer<typeof HierarchyDoc>;

export const HierarchyList = z.object({
  id: ListId,
  name: z.string(),
  openCount: z.int().min(0),
  statuses: z.array(HierarchyStatus),
  docs: z.array(HierarchyDoc),
});
export type HierarchyList = z.infer<typeof HierarchyList>;

export type HierarchyFolder = {
  id: FolderId;
  name: string;
  folders: HierarchyFolder[];
  lists: HierarchyList[];
  docs: HierarchyDoc[];
};

export type HierarchyFolderInput = {
  id: string;
  name: string;
  folders: HierarchyFolderInput[];
  lists: z.input<typeof HierarchyList>[];
  docs: z.input<typeof HierarchyDoc>[];
};

const HierarchyFolderSchema: z.ZodType<HierarchyFolder, HierarchyFolderInput> = z
  .object({
    id: FolderId,
    name: z.string(),
    folders: z.array(z.lazy(() => HierarchyFolderSchema)),
    lists: z.array(HierarchyList),
    docs: z.array(HierarchyDoc),
  })
  .meta({ id: 'HierarchyFolder' });

export const HierarchyFolder: z.ZodType<HierarchyFolder, HierarchyFolderInput> = HierarchyFolderSchema;

export const HierarchySpace = z.object({
  id: SpaceId,
  name: z.string(),
  folders: z.array(HierarchyFolder),
  lists: z.array(HierarchyList),
  docs: z.array(HierarchyDoc),
});
export type HierarchySpace = z.infer<typeof HierarchySpace>;

export const HierarchyOutput = z.object({ spaces: z.array(HierarchySpace) });
export type HierarchyOutput = z.infer<typeof HierarchyOutput>;

export const LIST_SORTS = ['manual', 'due', 'priority'] as const;
export const ListSort = z.enum(LIST_SORTS);
export type ListSort = z.infer<typeof ListSort>;

export const PRIORITY_FILTER_VALUES = [...TASK_PRIORITIES, 'none'] as const;
export const PriorityFilter = z.enum(PRIORITY_FILTER_VALUES);
export type PriorityFilter = z.infer<typeof PriorityFilter>;

export const ListTasksFilters = z.object({
  priorities: z.array(PriorityFilter).max(PRIORITY_FILTER_VALUES.length).optional(),
  taskTypes: z.array(TaskType).max(TASK_TYPES.length).optional(),
  assigneeActorId: ActorId.nullish(),
  tagIds: z.array(TagId).max(TAG_IDS_MAX).optional(),
  showClosed: z.boolean().default(false),
  q: z.string().trim().max(SEARCH_QUERY_MAX_LENGTH).optional(),
  filter: FilterGroup.nullish().describe(
    'Advanced filter: an AND/OR group with conditions and groups inside it (see the tool description). It combines with AND with the other filters. Without a complete condition, it does not filter.',
  ),
});
export type ListTasksFilters = z.input<typeof ListTasksFilters>;

export const ListTasksInput = z.object({
  listId: ListId,
  sort: ListSort.default('manual'),
  filters: ListTasksFilters.prefault({}),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
  today: IsoDate.nullish().describe('The today date of the requester (YYYY-MM-DD), in their time zone: required when the filter has an overdue condition; otherwise ignored.'),
});
export type ListTasksInput = z.input<typeof ListTasksInput>;
export type ParsedListTasksInput = z.output<typeof ListTasksInput>;

export const ListTasksOutput = z.object({
  items: z.array(TaskSummary),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
});
export type ListTasksOutput = z.infer<typeof ListTasksOutput>;

export const FIND_TASKS_LIST_IDS_MAX = 50;
export const FIND_TASKS_ASSIGNEES_MAX = 50;

export const FIND_TASKS_SORTS = ['due', 'priority', 'updated', 'created'] as const;
export const FindTasksSort = z.enum(FIND_TASKS_SORTS);
export type FindTasksSort = z.infer<typeof FindTasksSort>;

function isDueNoneAlone(value: { from?: string | undefined; to?: string | undefined; overdue?: boolean | undefined; none?: boolean | undefined }): boolean {
  return value.none !== true || (value.from === undefined && value.to === undefined && value.overdue !== true);
}

function isDueRangeOrdered(value: { from?: string | undefined; to?: string | undefined }): boolean {
  return value.from === undefined || value.to === undefined || value.from <= value.to;
}

export const FindTasksDue = z
  .strictObject({
    from: IsoDate.optional().describe('Only tasks due on or after this date (YYYY-MM-DD, inclusive).'),
    to: IsoDate.optional().describe('Only tasks due on or before this date (YYYY-MM-DD, inclusive).'),
    overdue: z
      .boolean()
      .optional()
      .describe('true: only tasks due before today (the today of the person, returned in the response) and outside the closed group.'),
    none: z.boolean().optional().describe('true: only tasks with no due date. It cannot be combined with from, to or overdue.'),
  })
  .refine(isDueNoneAlone, { error: 'due.none cannot be combined with due.from, due.to or due.overdue', path: ['none'] })
  .refine(isDueRangeOrdered, { error: 'due.from cannot come after due.to', path: ['to'] });
export type FindTasksDue = z.infer<typeof FindTasksDue>;

export const FindTasksFields = {
  listIds: z.array(ListId).max(FIND_TASKS_LIST_IDS_MAX).optional(),
  statusGroups: z.array(StatusGroup).max(STATUS_GROUPS.length).optional(),
  assigneeActorIds: z.array(ActorId.nullable()).max(FIND_TASKS_ASSIGNEES_MAX).optional(),
  tagIds: z.array(TagId).max(TAG_IDS_MAX).optional(),
  taskTypes: z.array(TaskType).max(TASK_TYPES.length).optional(),
  due: FindTasksDue.optional(),
  updatedFrom: IsoDateTime.optional(),
  updatedTo: IsoDateTime.optional(),
  includeClosed: z.boolean().default(false),
  topLevelOnly: z.boolean().default(false),
  sort: FindTasksSort.default('due'),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
};

const FIND_TASKS_PERIOD_ORDER: { error: string; path: string[] } = { error: 'updatedFrom cannot come after updatedTo', path: ['updatedTo'] };

export const FindTasksInput = z
  .object({
    ...FindTasksFields,
    priorities: z.array(PriorityFilter).max(PRIORITY_FILTER_VALUES.length).optional(),
    today: IsoDate,
  })
  .refine(isSearchPeriodOrdered, FIND_TASKS_PERIOD_ORDER);
export type FindTasksInput = z.input<typeof FindTasksInput>;
export type ParsedFindTasksInput = z.output<typeof FindTasksInput>;

export const FindTasksItem = TaskSummary.extend({
  listPath: z.string(),
  statusName: z.string(),
  assigneeName: z.string().nullable(),
});
export type FindTasksItem = z.infer<typeof FindTasksItem>;

export const FindTasksOutput = z.object({
  items: z.array(FindTasksItem),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
});
export type FindTasksOutput = z.infer<typeof FindTasksOutput>;

export const ListSubtasksOutput = z.object({ items: z.array(TaskSummary) });
export type ListSubtasksOutput = z.infer<typeof ListSubtasksOutput>;

export const ListTaskActivityInput = z.object({
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListTaskActivityInput = z.input<typeof ListTaskActivityInput>;
export type ParsedListTaskActivityInput = z.output<typeof ListTaskActivityInput>;

export const ActivityValue = z.union([z.string(), z.number(), z.null()]);
export type ActivityValue = z.infer<typeof ActivityValue>;

export const ActivityChange = z.object({
  field: z.enum(TASK_CHANGE_FIELDS),
  from: ActivityValue,
  to: ActivityValue,
});
export type ActivityChange = z.infer<typeof ActivityChange>;

export const ActivityActor = z.object({ id: ActorId, kind: ActorKind, name: z.string() });
export type ActivityActor = z.infer<typeof ActivityActor>;

export const ActivitySession = z.object({ id: AgentSessionId, name: z.string() });
export type ActivitySession = z.infer<typeof ActivitySession>;

export const ActivityDetail = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tag'), tagId: TagId, name: z.string() }),
  z.object({
    kind: z.literal('checklist'),
    checklistId: ChecklistId,
    title: z.string(),
    text: z.string().nullable(),
    previousTitle: z.string().nullable(),
    previousText: z.string().nullable(),
    done: z.boolean().nullable(),
  }),
  z.object({
    kind: z.literal('field'),
    fieldId: FieldId,
    name: z.string(),
    type: FieldType,
    from: ActivityValue,
    to: ActivityValue,
  }),
  z.object({ kind: z.literal('recurrence'), recurrence: Recurrence.nullable() }),
  z.object({ kind: z.literal('occurrence'), ref: TaskRef, dueDate: IsoDate }),
  z
    .object({
      kind: z.literal('link'),
      linkId: LinkId,
      relation: TaskLinkRelation,
      otherKind: LinkOtherKind,
      ref: z.union([TaskRef, DocRef]),
    })
    .refine((detail) => (detail.otherKind === 'doc' ? DOC_REF_PATTERN.test(detail.ref) : TASK_REF_PATTERN.test(detail.ref)), {
      path: ['ref'],
      message: 'the ref must be of the kind of the other end',
    }),
  z.object({ kind: z.literal('attachment'), attachmentId: AttachmentId, name: z.string() }),
  z.object({ kind: z.literal('pull_request'), pullRequestId: PullRequestId, owner: GithubOwner, repo: GithubRepo, number: PullRequestNumber }),
]);
export type ActivityDetail = z.infer<typeof ActivityDetail>;

export const ActivityEntry = z.object({
  id: ActivityId,
  operation: z.string().min(1),
  revision: z.int().min(1).nullable(),
  createdAt: IsoDateTime,
  actor: ActivityActor,
  session: ActivitySession.nullable(),
  changes: z.array(ActivityChange),
  detail: ActivityDetail.nullable(),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

export const ListTaskActivityOutput = z.object({
  items: z.array(ActivityEntry),
  nextCursor: z.string().nullable(),
});
export type ListTaskActivityOutput = z.infer<typeof ListTaskActivityOutput>;

export const WorkspaceActor = z.object({ id: ActorId, kind: ActorKind, name: z.string() });
export type WorkspaceActor = z.infer<typeof WorkspaceActor>;

export const ListActorsOutput = z.object({ items: z.array(WorkspaceActor) });
export type ListActorsOutput = z.infer<typeof ListActorsOutput>;

export const MyWorkGroup = z.object({ items: z.array(TaskSummary), total: z.int().min(0) });
export type MyWorkGroup = z.infer<typeof MyWorkGroup>;

export const MyWorkOutput = z.object({ weekStart: IsoDate, weekEnd: IsoDate, overdue: MyWorkGroup, week: MyWorkGroup, done: MyWorkGroup });
export type MyWorkOutput = z.infer<typeof MyWorkOutput>;
