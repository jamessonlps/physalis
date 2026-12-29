import './zod-runtime.ts';
import { z } from 'zod';
import {
  AgentAttachFileInput,
  AgentAttachFileResponse,
  AgentBeginUploadInput,
  AgentDetachFileInput,
  AgentDetachFileResponse,
  AgentFileReadInput,
  AgentUploadAttachmentInput,
  AttachmentTargetRef,
  FileTextExtraction,
  MCP_ATTACHMENTS_MAX,
  McpAttachment,
  McpFileSummary,
} from './agent-attachments.ts';
import { ATTACHMENT_MAX_BYTES } from './files.ts';
import {
  AgentChecklistOpResult,
  AgentSetTaskFieldsInput,
  AgentSetTaskFieldsResponse,
  AgentSetTaskParentResponse,
  AgentSetTaskTagsInput,
  AgentSetTaskTagsResponse,
  AgentUpdateChecklistInput,
  AgentUpdateChecklistResponse,
} from './agent-content.ts';
import { ConnectionPlace, ConnectionScope, OpenWorkPeriod } from './agents.ts';
import { StatusGroup } from './enums.ts';
import { TraceId } from './context.ts';
import { CURSOR_MAX_LENGTH } from './cursor.ts';
import { CommentBody } from './comments.ts';
import { AgentDocLifecycleResponse, DocListState } from './archive-docs.ts';
import { TRASH_RETENTION_DAYS } from './trash.ts';
import {
  AgentMoveDocResponse,
  AppendToDocInput,
  AppendToDocResponse,
  CreateDocInput,
  CreateDocResponse,
  DocListOrder,
  DocLocation,
  EditDocFieldsShape,
  EditDocResponse,
  RenameDocInput,
  refineEditDocFields,
} from './docs.ts';
import { ContextNeighbor, ContextNode, ExpandContextInput, TaskContentField } from './graph.ts';
import { DOC_VERSION_PAGE_SIZE, DocVersionAuthor, DocVersionCompare, DocVersionHunk, DocVersionId, DocVersionSummary, DocVersionVia } from './doc-versions.ts';
import {
  BeginImportInput,
  BeginImportResponse,
  splitRecordImportNote,
  FinishImportInput,
  FinishImportResponse,
  RecordImportNoteFields,
  RecordImportNoteResponse,
} from './imports.ts';
import { LinkOtherKind, TaskLink } from './links.ts';
import {
  AGENT_TASK_REMINDERS_MAX,
  AgentAddReminderInput,
  AgentAddReminderResponse,
  AgentLinkDocResponse,
  AgentLinkTasksInput,
  AgentLinkTasksResponse,
  AgentReminder,
  AgentRemoveReminderInput,
  AgentRemoveReminderResponse,
  AgentSetTaskRecurrenceInput,
  AgentSetTaskRecurrenceResponse,
  AgentUnlinkDocInput,
  AgentUnlinkDocResponse,
  AgentUnlinkTasksInput,
  AgentUnlinkTasksResponse,
} from './agent-task-writes.ts';
import { ItemReference, REFERENCES_PAGE_DEFAULT, REFERENCES_PAGE_MAX } from './item-references.ts';
import { Recurrence } from './recurrence.ts';
import { PLAN_TASKS_MAX, PlanConflictTask, PlanId, PlanKind, PlanOutcome, PlanState, ProposePlanInput } from './plans.ts';
import {
  ActorId,
  ChecklistId,
  AgentSessionId,
  ConnectionId,
  ChecklistItemId,
  CommentId,
  DocId,
  DocIdOrRef,
  DocRef,
  FolderId,
  ItemIdOrRef,
  ListId,
  SpaceId,
  StatusId,
  TaskId,
  TaskIdOrRef,
  TaskRef,
  WorkspaceId,
} from './ids.ts';
import { Tag } from './tags.ts';
import {
  ActivityActor,
  ActivityChange,
  ActivityDetail,
  FindTasksFields,
  FindTasksItem,
  ListTasksFilters,
  ListTasksInput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  PRIORITY_FILTER_VALUES,
  SubtaskCounts,
  TaskSummary,
} from './reads.ts';
import { isSearchPeriodOrdered, SEARCH_PERIOD_ORDER, SearchHit, SearchInput, SearchLayer } from './search.ts';
import {
  AgentMoveFolderResponse,
  AgentMoveListResponse,
  AgentReorderSpaceResponse,
  CreateFolderInput,
  CreateListInput,
  CreateSpaceInput,
  RenameStructureInput,
} from './structure.ts';
import {
  AgentCreateTaskInput,
  CreateTaskResponse,
  IdempotencyKey,
  IsoDate,
  IsoDateTime,
  TaskPriority,
  TaskType,
  UpdateTaskInput,
  UpdateTaskResponse,
} from './tasks.ts';

export const MCP_TOOL_NAMES = [
  'search',
  'get_item',
  'list_tasks',
  'create_space',
  'create_folder',
  'create_list',
  'create_task',
  'update_task',
  'add_comment',
  'create_doc',
  'append_to_doc',
  'get_context',
  'propose_plan',
  'get_plan',
  'begin_import',
  'record_import_note',
  'finish_import',
  'set_task_tags',
  'set_task_fields',
  'update_checklist',
  'set_task_parent',
  'get_session',
  'list_hierarchy',
  'list_actors',
  'list_tags',
  'get_list',
  'list_docs',
  'list_comments',
  'get_task_activity',
  'link_tasks',
  'unlink_tasks',
  'set_task_recurrence',
  'add_reminder',
  'remove_reminder',
  'find_tasks',
  'rename_space',
  'rename_folder',
  'rename_list',
  'rename_doc',
  'attach_file',
  'detach_file',
  'upload_attachment',
  'begin_upload',
  'edit_doc',
  'archive_doc',
  'delete_doc',
  'restore_doc',
  'restore_doc_from_trash',
  'move_folder',
  'move_list',
  'move_doc',
  'reorder_space',
  'list_doc_versions',
  'get_doc_version',
  'begin_download',
  'read_attachment',
  'link_doc',
  'unlink_doc',
  'list_references',
] as const;
export const McpToolName = z.enum(MCP_TOOL_NAMES);
export type McpToolName = z.infer<typeof McpToolName>;

const McpCursor = z
  .string()
  .min(1)
  .max(CURSOR_MAX_LENGTH)
  .describe('Opaque cursor: the nextCursor from the previous response, to continue where it stopped.');

const IdempotencyKeyArgument = IdempotencyKey.describe(
  'Idempotency key chosen by you: repeating the same request with the same key returns the stored response, with no new effect.',
);

export const SearchToolInput = z
  .object({
    q: SearchInput.shape.q.describe('Search term (accepts quotes, OR and -term) or a ref such as TASK-12 or DOC-3.'),
    limit: SearchInput.shape.limit.describe('How many items per page.'),
    cursor: McpCursor.optional(),
    listIds: SearchInput.shape.listIds.describe('List ids: only tasks in those lists and docs that live in them (OR). Empty or absent does not filter.'),
    statusGroups: SearchInput.shape.statusGroups.describe('Status groups (not_started, active, closed): only tasks in those groups; drops the docs. Empty or absent does not filter.'),
    updatedFrom: SearchInput.shape.updatedFrom.describe('Only items changed from this instant on (ISO 8601, inclusive).'),
    updatedTo: SearchInput.shape.updatedTo.describe('Only items changed up to this instant (ISO 8601, inclusive).'),
    kinds: SearchInput.shape.kinds.describe('What to search: task, doc or both. Empty or absent: both.'),
  })
  .refine(isSearchPeriodOrdered, SEARCH_PERIOD_ORDER);
export type SearchToolInput = z.input<typeof SearchToolInput>;

export const SearchToolOutput = z.object({
  items: z.array(SearchHit),
  nextCursor: z.string().nullable(),
  degraded: z.boolean(),
  layers: z.array(SearchLayer).min(1),
  trace_id: TraceId,
});
export type SearchToolOutput = z.infer<typeof SearchToolOutput>;

export const GetItemToolInput = z
  .object({
    ref: ItemIdOrRef.optional().describe('The task or the doc: its ref (TASK-12, DOC-7) or its id (UUID). Give ref or id, only one of the two; ref is the recommended one.'),
    id: ItemIdOrRef.optional().describe('The same as ref (an id or a ref), kept for compatibility. Give ref or id, only one of the two.'),
    cursor: McpCursor.optional(),
  })
  .transform((value, context) => {
    const locator = value.ref ?? value.id;
    if (locator === undefined || (value.ref !== undefined && value.id !== undefined)) {
      context.issues.push({ code: 'custom', input: value, path: ['ref'], message: 'Give ref or id, only one of the two.' });
      return z.NEVER;
    }
    if (DocRef.safeParse(locator).success) {
      if (value.cursor !== undefined) {
        context.issues.push({ code: 'custom', input: value, path: ['cursor'], message: 'The cursor only applies to a task: the doc text is read through the resource.' });
        return z.NEVER;
      }
      return { kind: 'doc' as const, locator, cursor: undefined };
    }
    if (TaskRef.safeParse(locator).success) return { kind: 'task' as const, locator, cursor: value.cursor };
    return { kind: 'id' as const, locator, cursor: value.cursor };
  });
export type GetItemToolInput = z.input<typeof GetItemToolInput>;

export const McpTaskLink = z.object({ id: TaskId, ref: TaskRef, title: z.string() });
export type McpTaskLink = z.infer<typeof McpTaskLink>;

export const McpSubtaskLink = McpTaskLink.extend({ statusGroup: StatusGroup });
export type McpSubtaskLink = z.infer<typeof McpSubtaskLink>;

export const McpItem = z.object({
  id: TaskId,
  ref: TaskRef,
  title: z.string(),
  listId: ListId,
  parentTaskId: TaskId.nullable(),
  statusId: StatusId,
  taskType: TaskType,
  priority: TaskPriority.nullable(),
  startDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  assigneeActorId: ActorId.nullable(),
  estimateMinutes: z.int().nullable(),
  revision: z.int().min(1),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  descriptionMd: z.string(),
  descriptionOffset: z.int().min(0),
  descriptionLength: z.int().min(0),
});
export type McpItem = z.infer<typeof McpItem>;

export const MCP_DOC_RESOURCE_PREFIX = 'app://doc/';

export const MCP_SUBTASK_LINKS_MAX = 50;

export const MCP_CHECKLISTS_MAX = 10;
export const MCP_CHECKLIST_ITEMS_MAX = 50;
export const MCP_FIELDS_MAX = 50;
export const MCP_CHECKLIST_TEXT_MAX = 120;
export const MCP_COMMENTS_LATEST_MAX = 5;
export const MCP_COMMENT_BODY_MAX = 500;
export const MCP_LINKS_MAX = 20;

export const McpChecklistItem = z.object({ id: ChecklistItemId, text: z.string(), done: z.boolean() });
export type McpChecklistItem = z.infer<typeof McpChecklistItem>;

export const McpChecklistSummary = z.object({
  id: ChecklistId,
  title: z.string(),
  total: z.int().min(0),
  closed: z.int().min(0),
  items: z.array(McpChecklistItem).max(MCP_CHECKLIST_ITEMS_MAX),
});
export type McpChecklistSummary = z.infer<typeof McpChecklistSummary>;

export const MCP_REFERENCES_MAX = 20;

export const McpReferences = z.object({ total: z.int().min(0), items: z.array(ItemReference).max(MCP_REFERENCES_MAX) });
export type McpReferences = z.infer<typeof McpReferences>;

export const McpComment = z.object({
  id: CommentId,
  author: ActivityActor,
  bodyMd: z.string(),
  truncated: z.boolean(),
  createdAt: IsoDateTime,
  editedAt: IsoDateTime.nullable(),
});
export type McpComment = z.infer<typeof McpComment>;

export const GetItemToolOutput = z.object({
  item: McpItem,
  subtasks: SubtaskCounts,
  tags: z.array(Tag),
  subtaskLinks: z.array(McpSubtaskLink).max(MCP_SUBTASK_LINKS_MAX),
  checklists: z.array(McpChecklistSummary).max(MCP_CHECKLISTS_MAX),
  fields: z.array(TaskContentField).max(MCP_FIELDS_MAX),
  comments: z.object({ total: z.int().min(0), latest: z.array(McpComment).max(MCP_COMMENTS_LATEST_MAX) }),
  links: z.object({ total: z.int().min(0), items: z.array(TaskLink).max(MCP_LINKS_MAX) }),
  docs: McpReferences,
  recurrence: Recurrence.nullable(),
  reminders: z.array(AgentReminder).max(AGENT_TASK_REMINDERS_MAX),
  attachments: z.array(McpAttachment).max(MCP_ATTACHMENTS_MAX),
  nextCursor: z.string().nullable(),
  trace_id: TraceId,
});
export type GetItemToolOutput = z.infer<typeof GetItemToolOutput>;

export const McpDocItem = z.object({
  id: DocId,
  ref: DocRef,
  title: z.string(),
  location: DocLocation,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resource: z.string().regex(/^app:\/\/doc\/DOC-[1-9][0-9]*$/),
  attachments: z.array(McpAttachment).max(MCP_ATTACHMENTS_MAX),
  references: McpReferences,
});
export type McpDocItem = z.infer<typeof McpDocItem>;

export const GetItemDocResult = z.object({ doc: McpDocItem, trace_id: TraceId });
export type GetItemDocResult = z.infer<typeof GetItemDocResult>;

export const GetItemToolResult = z.union([GetItemToolOutput, GetItemDocResult]);
export type GetItemToolResult = z.infer<typeof GetItemToolResult>;

export const ListTasksToolInput = ListTasksInput.extend({
  filters: ListTasksFilters.extend({
    priorities: z
      .array(TaskPriority.nullable())
      .max(PRIORITY_FILTER_VALUES.length)
      .optional()
      .describe('Priorities to include: urgent, high, normal and null for a task with no priority. Empty or absent does not filter.'),
    tagIds: ListTasksFilters.shape.tagIds.describe(
      'Tag ids: only tasks that have any of them (OR). The ids come in the tags of each task. Empty or absent does not filter.',
    ),
  }).prefault({}),
}).transform(({ filters: { priorities, ...others }, ...request }) => ({
  ...request,
  filters: priorities === undefined ? others : { ...others, priorities: priorities.map((priority) => priority ?? 'none') },
}));
export type ListTasksToolInput = z.input<typeof ListTasksToolInput>;

export const McpListStatus = z.object({
  id: StatusId,
  name: z.string(),
  group: StatusGroup,
});
export type McpListStatus = z.infer<typeof McpListStatus>;

export const ListTasksToolOutput = z.object({
  items: z.array(TaskSummary),
  statuses: z.array(McpListStatus),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
  trace_id: TraceId,
});
export type ListTasksToolOutput = z.infer<typeof ListTasksToolOutput>;

export const CreateSpaceToolInput = CreateSpaceInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type CreateSpaceToolInput = z.input<typeof CreateSpaceToolInput>;
export const CreateFolderToolInput = CreateFolderInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type CreateFolderToolInput = z.input<typeof CreateFolderToolInput>;
export const CreateListToolInput = CreateListInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type CreateListToolInput = z.input<typeof CreateListToolInput>;
export const CreateTaskToolInput = AgentCreateTaskInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type CreateTaskToolInput = z.input<typeof CreateTaskToolInput>;
export const UpdateTaskToolInput = UpdateTaskInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type UpdateTaskToolInput = z.input<typeof UpdateTaskToolInput>;
export const AddCommentToolInput = z.object({
  taskId: TaskIdOrRef.describe('The task to comment on: its id (UUID) or its ref (TASK-12).'),
  bodyMd: CommentBody,
  idempotencyKey: IdempotencyKeyArgument,
});
export type AddCommentToolInput = z.input<typeof AddCommentToolInput>;
export const CreateDocToolInput = CreateDocInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type CreateDocToolInput = z.input<typeof CreateDocToolInput>;
export const AppendToDocToolInput = AppendToDocInput.extend({
  doc: DocIdOrRef.describe('The doc the text will be appended to: its id (UUID) or its ref (DOC-12).'),
  idempotencyKey: IdempotencyKeyArgument,
});
export type AppendToDocToolInput = z.input<typeof AppendToDocToolInput>;

const WriteOutcome = { replayed: z.boolean(), trace_id: TraceId } as const;

export const CreateSpaceToolOutput = z.object({ id: SpaceId, ...WriteOutcome });
export type CreateSpaceToolOutput = z.infer<typeof CreateSpaceToolOutput>;
export const CreateFolderToolOutput = z.object({ id: FolderId, ...WriteOutcome });
export type CreateFolderToolOutput = z.infer<typeof CreateFolderToolOutput>;
export const CreateListToolOutput = z.object({ id: ListId, ...WriteOutcome });
export type CreateListToolOutput = z.infer<typeof CreateListToolOutput>;
export const CreateTaskToolOutput = CreateTaskResponse.extend(WriteOutcome);
export type CreateTaskToolOutput = z.infer<typeof CreateTaskToolOutput>;
export const UpdateTaskToolOutput = UpdateTaskResponse.extend(WriteOutcome);
export type UpdateTaskToolOutput = z.infer<typeof UpdateTaskToolOutput>;
export const AddCommentToolOutput = z.object({
  id: CommentId,
  taskId: TaskId,
  taskRef: TaskRef.describe('The ref (TASK-12) of the task the comment was written on.'),
  ...WriteOutcome,
});
export type AddCommentToolOutput = z.infer<typeof AddCommentToolOutput>;
export const CreateDocToolOutput = CreateDocResponse.extend(WriteOutcome);
export type CreateDocToolOutput = z.infer<typeof CreateDocToolOutput>;
export const AppendToDocToolOutput = AppendToDocResponse.extend(WriteOutcome);
export type AppendToDocToolOutput = z.infer<typeof AppendToDocToolOutput>;

export const GetContextToolInput = ExpandContextInput.extend({
  ref: ExpandContextInput.shape.ref.describe('The starting item, a task or a doc: its ref (TASK-12, DOC-7) or its id (UUID).'),
  depth: ExpandContextInput.shape.depth.describe('How many hops from the item: 1 (default) or 2.'),
  limit: ExpandContextInput.shape.limit.describe('How many neighbors per source item (default 10, up to 25).'),
  relations: ExpandContextInput.shape.relations.describe(
    'Relations to follow, from the point of view of the source item: blocks, blocked_by, related, mentions and mentioned_by. Absent: all.',
  ),
});
export type GetContextToolInput = z.input<typeof GetContextToolInput>;

export const GetContextToolOutput = z.object({
  center: ContextNode,
  neighbors: z.array(ContextNeighbor),
  truncated: z.boolean(),
  omitted: z.int().min(0),
  trace_id: TraceId,
});
export type GetContextToolOutput = z.infer<typeof GetContextToolOutput>;

const PlanOptions = ProposePlanInput.options;
const ProposePlanToolShape = z.object({
  kind: PlanKind.describe('The plan kind: move (move to toListId), archive (archive) or bulk_update (change in bulk with changes).'),
  title: PlanOptions[0].shape.title.describe('The plan title, as the person will see it in "Approvals" (1 to 200 characters).'),
  taskIds: PlanOptions[0].shape.taskIds.describe(`The plan tasks, each one by its id (UUID) or its ref (TASK-12), in any mix: 1 to ${String(PLAN_TASKS_MAX)}, with no repetition (the same task by id and by ref counts as a repetition).`),
  toListId: PlanOptions[1].shape.toListId.optional().describe('The destination list: only for the move kind, and required there.'),
  changes: PlanOptions[2].shape.changes.optional().describe('What to change on all the tasks: only for the bulk_update kind, and required there.'),
  idempotencyKey: IdempotencyKeyArgument,
});

export const ProposePlanToolInput = ProposePlanToolShape.transform(({ idempotencyKey, toListId, changes, ...base }, context) => {
  const candidate = { ...base, ...(toListId === undefined ? {} : { toListId }), ...(changes === undefined ? {} : { changes }) };
  const parsed = ProposePlanInput.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      if (issue.code === 'unrecognized_keys') {
        for (const key of issue.keys) context.issues.push({ code: 'unrecognized_keys', keys: [key], input: undefined, path: [...issue.path, key] });
      } else {
        context.issues.push({ ...issue, input: undefined });
      }
    }
    return z.NEVER;
  }
  return { plan: parsed.data, idempotencyKey };
});
export type ProposePlanToolInput = z.input<typeof ProposePlanToolInput>;

export const GetPlanToolInput = z.object({ planId: PlanId.describe('The plan id, as propose_plan returned it.') });
export type GetPlanToolInput = z.input<typeof GetPlanToolInput>;

export const McpPlanTask = z.object({ ref: TaskRef, title: z.string() });
export type McpPlanTask = z.infer<typeof McpPlanTask>;

export const McpPlanConflictTask = PlanConflictTask.extend({
  ref: TaskRef.nullable().describe('The ref (TASK-12) of the task, from the proposal snapshot; null when the snapshot does not have the task.'),
});
export type McpPlanConflictTask = z.infer<typeof McpPlanConflictTask>;

export const McpPlanOutcome = z.discriminatedUnion('kind', [
  PlanOutcome.options[0],
  z.object({ kind: z.literal('conflict'), tasks: z.array(McpPlanConflictTask).min(1) }),
  PlanOutcome.options[2],
]);
export type McpPlanOutcome = z.infer<typeof McpPlanOutcome>;

export const McpPlan = z.object({
  id: PlanId,
  title: z.string(),
  kind: PlanKind,
  state: PlanState,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  decidedAt: IsoDateTime.nullable(),
  outcome: McpPlanOutcome.nullable(),
  operationCount: z.int().min(1).max(PLAN_TASKS_MAX),
  tasks: z.array(McpPlanTask).max(PLAN_TASKS_MAX),
  tasksOmitted: z.int().min(0).max(PLAN_TASKS_MAX),
});
export type McpPlan = z.infer<typeof McpPlan>;

export const ProposePlanToolOutput = z.object({ plan: McpPlan, ...WriteOutcome });
export type ProposePlanToolOutput = z.infer<typeof ProposePlanToolOutput>;

export const GetPlanToolOutput = z.object({ plan: McpPlan, trace_id: TraceId });
export type GetPlanToolOutput = z.infer<typeof GetPlanToolOutput>;

export const BeginImportToolInput = BeginImportInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type BeginImportToolInput = z.input<typeof BeginImportToolInput>;
export const BeginImportToolOutput = BeginImportResponse.extend(WriteOutcome);
export type BeginImportToolOutput = z.infer<typeof BeginImportToolOutput>;

export const RecordImportNoteToolInput = RecordImportNoteFields.extend({ idempotencyKey: IdempotencyKeyArgument }).transform(
  ({ idempotencyKey, ...fields }, context) => ({ ...splitRecordImportNote(fields, context), idempotencyKey }),
);
export type RecordImportNoteToolInput = z.input<typeof RecordImportNoteToolInput>;
export const RecordImportNoteToolOutput = RecordImportNoteResponse.extend(WriteOutcome);
export type RecordImportNoteToolOutput = z.infer<typeof RecordImportNoteToolOutput>;

export const FinishImportToolInput = FinishImportInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type FinishImportToolInput = z.input<typeof FinishImportToolInput>;
export const FinishImportToolOutput = FinishImportResponse.extend(WriteOutcome);
export type FinishImportToolOutput = z.infer<typeof FinishImportToolOutput>;

const ContentTaskRef = TaskIdOrRef.describe('The task: its id (UUID) or its ref (TASK-12).');

export const SetTaskTagsToolInput = z
  .object({ ref: ContentTaskRef, ...AgentSetTaskTagsInput.shape, idempotencyKey: IdempotencyKeyArgument })
  .refine((value) => (value.add?.length ?? 0) + (value.remove?.length ?? 0) > 0, { error: 'Give at least one tag in add or remove.', path: ['add'] });
export type SetTaskTagsToolInput = z.input<typeof SetTaskTagsToolInput>;
export const SetTaskTagsToolOutput = AgentSetTaskTagsResponse.extend(WriteOutcome);
export type SetTaskTagsToolOutput = z.infer<typeof SetTaskTagsToolOutput>;

export const SetTaskFieldsToolInput = z.object({ ref: ContentTaskRef, ...AgentSetTaskFieldsInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type SetTaskFieldsToolInput = z.input<typeof SetTaskFieldsToolInput>;
export const SetTaskFieldsToolOutput = AgentSetTaskFieldsResponse.extend(WriteOutcome);
export type SetTaskFieldsToolOutput = z.infer<typeof SetTaskFieldsToolOutput>;

export const UpdateChecklistToolInput = z.object({ ref: ContentTaskRef, ...AgentUpdateChecklistInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type UpdateChecklistToolInput = z.input<typeof UpdateChecklistToolInput>;
export const UpdateChecklistToolOutput = AgentUpdateChecklistResponse.extend(WriteOutcome);
export type UpdateChecklistToolOutput = z.infer<typeof UpdateChecklistToolOutput>;
export type McpChecklistOpResult = z.infer<typeof AgentChecklistOpResult>;

export const SetTaskParentToolInput = z.object({
  ref: ContentTaskRef,
  expectedRevision: AgentSetTaskTagsInput.shape.expectedRevision,
  parentRef: TaskIdOrRef.nullable().describe('The parent task, from the same list: its id (UUID) or its ref (TASK-7); or null to return to the top level.'),
  idempotencyKey: IdempotencyKeyArgument,
});
export type SetTaskParentToolInput = z.input<typeof SetTaskParentToolInput>;
export const SetTaskParentToolOutput = AgentSetTaskParentResponse.extend(WriteOutcome);
export type SetTaskParentToolOutput = z.infer<typeof SetTaskParentToolOutput>;

export const GetSessionToolInput = z.object({});
export type GetSessionToolInput = z.input<typeof GetSessionToolInput>;

export const McpSessionView = z.object({
  workspaceId: WorkspaceId,
  agent: z.object({ actorId: ActorId, name: z.string() }),
  connection: z.object({
    id: ConnectionId,
    name: z.string(),
    scopes: z.array(ConnectionScope),
    places: z.array(ConnectionPlace).min(1),
    expiresAt: IsoDateTime.nullable(),
  }),
  person: z.object({ actorId: ActorId, name: z.string(), timezone: z.string().min(1) }),
  now: IsoDateTime,
  today: IsoDate,
  period: OpenWorkPeriod.nullable(),
});
export type McpSessionView = z.infer<typeof McpSessionView>;

export const GetSessionToolOutput = McpSessionView.extend({ trace_id: TraceId });
export type GetSessionToolOutput = z.infer<typeof GetSessionToolOutput>;

export const McpHierarchyNode = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('space'), id: SpaceId, name: z.string() }),
  z.object({ kind: z.literal('folder'), id: FolderId, name: z.string(), spaceId: SpaceId, parentFolderId: FolderId.nullable() }),
  z.object({ kind: z.literal('list'), id: ListId, name: z.string(), spaceId: SpaceId, folderId: FolderId.nullable() }),
]);
export type McpHierarchyNode = z.infer<typeof McpHierarchyNode>;

export const ListHierarchyToolInput = z.object({ cursor: McpCursor.optional() });
export type ListHierarchyToolInput = z.input<typeof ListHierarchyToolInput>;

export const ListHierarchyToolOutput = z.object({
  places: z
    .array(ConnectionPlace)
    .min(1)
    .describe(
      'The places of your connection: kind workspace (the whole workspace), or kind space, folder or list with its id, each with the path of names from the top. With path empty and a place that is not the workspace, the place is in a space the person keeps "Local only", and nothing under it shows up.',
    ),
  items: z.array(McpHierarchyNode),
  nextCursor: z.string().nullable(),
  trace_id: TraceId,
});
export type ListHierarchyToolOutput = z.infer<typeof ListHierarchyToolOutput>;

export const MCP_ACTOR_KINDS = ['person', 'agent', 'system'] as const;
export const McpActorKind = z.enum(MCP_ACTOR_KINDS);
export type McpActorKind = z.infer<typeof McpActorKind>;

export const McpActor = z.object({ id: ActorId, name: z.string(), kind: McpActorKind });
export type McpActor = z.infer<typeof McpActor>;

export const ListActorsToolInput = z.object({ cursor: McpCursor.optional() });
export type ListActorsToolInput = z.input<typeof ListActorsToolInput>;

export const ListActorsToolOutput = z.object({ items: z.array(McpActor), nextCursor: z.string().nullable(), trace_id: TraceId });
export type ListActorsToolOutput = z.infer<typeof ListActorsToolOutput>;

export const ListTagsToolInput = z.object({ cursor: McpCursor.optional() });
export type ListTagsToolInput = z.input<typeof ListTagsToolInput>;

export const ListTagsToolOutput = z.object({ items: z.array(Tag), nextCursor: z.string().nullable(), trace_id: TraceId });
export type ListTagsToolOutput = z.infer<typeof ListTagsToolOutput>;

export const GetListToolInput = z.object({ listId: ListId.describe('The list id, as list_hierarchy shows it.') });
export type GetListToolInput = z.input<typeof GetListToolInput>;

export const McpListField = TaskContentField.omit({ value: true });
export type McpListField = z.infer<typeof McpListField>;

export const GetListToolOutput = z.object({
  list: z.object({ id: ListId, name: z.string() }),
  path: z.object({
    space: z.object({ id: SpaceId, name: z.string() }),
    folders: z.array(z.object({ id: FolderId, name: z.string() })),
  }),
  statuses: z.array(McpListStatus),
  fields: z.array(McpListField),
  trace_id: TraceId,
});
export type GetListToolOutput = z.infer<typeof GetListToolOutput>;

export const ListDocsToolInput = z.object({
  location: DocLocation.optional().describe('Only the docs that live directly in this space, folder or list. Absent: all the docs the places of your connection reach.'),
  state: DocListState.default('active').describe('active (the default: the docs that show), archived (in "Archived") or trash (in the "Trash", until the permanent deletion).'),
  order: DocListOrder.default('recent').describe(
    'recent (the default: the last change first) or manual (the order of the sidebar; requires location and only with state active). To put a doc at the start of a place with move_doc, send afterDocId = the first doc of order manual; if the first one is the doc itself, it is already at the start.',
  ),
  cursor: McpCursor.optional(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT).describe('How many docs per page.'),
});
export type ListDocsToolInput = z.input<typeof ListDocsToolInput>;

export const McpDocListItem = McpDocItem.pick({ id: true, ref: true, title: true, location: true, updatedAt: true, resource: true }).extend({
  archivedAt: IsoDateTime.optional(),
  deletedAt: IsoDateTime.optional(),
  daysLeft: z.int().min(0).max(TRASH_RETENTION_DAYS).optional(),
});
export type McpDocListItem = z.infer<typeof McpDocListItem>;

export const ListDocsToolOutput = z.object({ items: z.array(McpDocListItem), nextCursor: z.string().nullable(), trace_id: TraceId });
export type ListDocsToolOutput = z.infer<typeof ListDocsToolOutput>;

export const ListCommentsToolInput = z.object({
  ref: TaskIdOrRef.describe('The task: its id (UUID) or its ref (TASK-12).'),
  cursor: McpCursor.optional(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT).describe('How many comments per page.'),
});
export type ListCommentsToolInput = z.input<typeof ListCommentsToolInput>;

export const ListCommentsToolOutput = z.object({ items: z.array(McpComment), nextCursor: z.string().nullable(), trace_id: TraceId });
export type ListCommentsToolOutput = z.infer<typeof ListCommentsToolOutput>;

export const GetTaskActivityToolInput = z.object({
  ref: TaskIdOrRef.describe('The task: its id (UUID) or its ref (TASK-12).'),
  cursor: McpCursor.optional(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT).describe('How many entries per page.'),
});
export type GetTaskActivityToolInput = z.input<typeof GetTaskActivityToolInput>;

export const MCP_ACTIVITY_VALUE_MAX = 500;

export const McpActivityChange = ActivityChange.extend({
  fromLength: z.int().min(0).nullable(),
  toLength: z.int().min(0).nullable(),
});
export type McpActivityChange = z.infer<typeof McpActivityChange>;

export const McpActivityDetail = z.discriminatedUnion('kind', [
  ActivityDetail.options[0],
  ActivityDetail.options[1],
  ActivityDetail.options[2],
  ActivityDetail.options[3],
  ActivityDetail.options[4],
  z.object({ kind: z.literal('link'), relation: TaskLink.shape.relation, ref: z.union([TaskRef, DocRef]).nullable() }),
  ActivityDetail.options[6],
  ActivityDetail.options[7],
]);
export type McpActivityDetail = z.infer<typeof McpActivityDetail>;

export const McpActivityEntry = z.object({
  at: IsoDateTime,
  actor: ActivityActor,
  operation: z.string().min(1),
  changes: z.array(McpActivityChange),
  detail: McpActivityDetail.nullable(),
  truncated: z.boolean(),
  sessionId: AgentSessionId.nullable(),
});
export type McpActivityEntry = z.infer<typeof McpActivityEntry>;

export const GetTaskActivityToolOutput = z.object({ items: z.array(McpActivityEntry), nextCursor: z.string().nullable(), trace_id: TraceId });
export type GetTaskActivityToolOutput = z.infer<typeof GetTaskActivityToolOutput>;

export const MCP_REMINDERS_MAX = AGENT_TASK_REMINDERS_MAX;
export const McpReminder = AgentReminder;
export type McpReminder = AgentReminder;

export const LinkTasksToolInput = z.object({
  ref: ContentTaskRef,
  otherRef: TaskIdOrRef.describe('The other task: its id (UUID) or its ref (TASK-7); it may be in another list, but it must be within your reach.'),
  kind: AgentLinkTasksInput.shape.kind,
  idempotencyKey: IdempotencyKeyArgument,
});
export type LinkTasksToolInput = z.input<typeof LinkTasksToolInput>;
export const LinkTasksToolOutput = AgentLinkTasksResponse.extend(WriteOutcome);
export type LinkTasksToolOutput = z.infer<typeof LinkTasksToolOutput>;

export const UnlinkTasksToolInput = z.object({ ref: ContentTaskRef, ...AgentUnlinkTasksInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type UnlinkTasksToolInput = z.input<typeof UnlinkTasksToolInput>;
export const UnlinkTasksToolOutput = AgentUnlinkTasksResponse.extend(WriteOutcome);
export type UnlinkTasksToolOutput = z.infer<typeof UnlinkTasksToolOutput>;

export const LinkDocToolInput = z.object({
  ref: ContentTaskRef,
  doc: DocIdOrRef.describe('The doc to link: its id (UUID) or its ref (DOC-7); it must be active (not archived, not in the trash) and within your reach.'),
  idempotencyKey: IdempotencyKeyArgument,
});
export type LinkDocToolInput = z.input<typeof LinkDocToolInput>;
export const LinkDocToolOutput = AgentLinkDocResponse.extend(WriteOutcome);
export type LinkDocToolOutput = z.infer<typeof LinkDocToolOutput>;

export const UnlinkDocToolInput = z.object({ ref: ContentTaskRef, ...AgentUnlinkDocInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type UnlinkDocToolInput = z.input<typeof UnlinkDocToolInput>;
export const UnlinkDocToolOutput = AgentUnlinkDocResponse.extend(WriteOutcome);
export type UnlinkDocToolOutput = z.infer<typeof UnlinkDocToolOutput>;

export const ListReferencesToolInput = z.object({
  ref: ItemIdOrRef.describe('The task or the doc: its ref (TASK-12, DOC-7) or its id (UUID).'),
  kind: LinkOtherKind.optional().describe('Only the references whose other end is a task or a doc; both when absent.'),
  cursor: McpCursor.optional(),
  limit: z.int().min(1).max(REFERENCES_PAGE_MAX).default(REFERENCES_PAGE_DEFAULT).describe('How many references per page.'),
});
export type ListReferencesToolInput = z.input<typeof ListReferencesToolInput>;

export const ListReferencesToolOutput = z.object({
  itemId: z.uuid(),
  items: z.array(ItemReference).max(REFERENCES_PAGE_MAX),
  total: z.int().min(0),
  nextCursor: z.string().nullable(),
  trace_id: TraceId,
});
export type ListReferencesToolOutput = z.infer<typeof ListReferencesToolOutput>;

export const SetTaskRecurrenceToolInput = z.object({ ref: ContentTaskRef, ...AgentSetTaskRecurrenceInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type SetTaskRecurrenceToolInput = z.input<typeof SetTaskRecurrenceToolInput>;
export const SetTaskRecurrenceToolOutput = AgentSetTaskRecurrenceResponse.extend(WriteOutcome);
export type SetTaskRecurrenceToolOutput = z.infer<typeof SetTaskRecurrenceToolOutput>;

export const AddReminderToolInput = z.object({ ref: ContentTaskRef, ...AgentAddReminderInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type AddReminderToolInput = z.input<typeof AddReminderToolInput>;
export const AddReminderToolOutput = AgentAddReminderResponse.extend(WriteOutcome);
export type AddReminderToolOutput = z.infer<typeof AddReminderToolOutput>;

export const RemoveReminderToolInput = z.object({ ref: ContentTaskRef, ...AgentRemoveReminderInput.shape, idempotencyKey: IdempotencyKeyArgument });
export type RemoveReminderToolInput = z.input<typeof RemoveReminderToolInput>;
export const RemoveReminderToolOutput = AgentRemoveReminderResponse.extend(WriteOutcome);
export type RemoveReminderToolOutput = z.infer<typeof RemoveReminderToolOutput>;

export const FindTasksToolInput = z
  .object({
    listIds: FindTasksFields.listIds.describe('List ids (up to 50): only tasks in those lists (OR). A list outside the places of your connection is not_found. Empty or absent does not filter.'),
    statusGroups: FindTasksFields.statusGroups.describe(
      'Status groups (not_started, active, closed): only tasks in those groups (OR). When given, includeClosed does not apply. Empty or absent: open tasks only, unless includeClosed is true.',
    ),
    assigneeActorIds: FindTasksFields.assigneeActorIds.describe(
      'Assignee actor ids (OR); null inside the array means a task with no assignee. The ids come from list_actors. Empty or absent does not filter.',
    ),
    priorities: z
      .array(TaskPriority.nullable())
      .max(PRIORITY_FILTER_VALUES.length)
      .optional()
      .describe('Priorities to include (OR): urgent, high, normal and null for a task with no priority. Empty or absent does not filter.'),
    tagIds: FindTasksFields.tagIds.describe('Tag ids: only tasks that have any of them (OR). The ids come in the tags of each task and in list_tags. Empty or absent does not filter.'),
    taskTypes: FindTasksFields.taskTypes.describe('Task types (OR): task, bug, improvement, research, milestone. Empty or absent does not filter.'),
    due: FindTasksFields.due.describe('Due-date condition: { from?, to?, overdue?, none? }. from and to are inclusive dates; overdue is due before today and outside the closed group; none is no due date and stands alone.'),
    updatedFrom: FindTasksFields.updatedFrom.describe('Only tasks changed from this instant on (ISO 8601, inclusive).'),
    updatedTo: FindTasksFields.updatedTo.describe('Only tasks changed up to this instant (ISO 8601, inclusive).'),
    includeClosed: FindTasksFields.includeClosed.describe('true also returns the tasks of the closed group. Default false. Ignored when statusGroups is given.'),
    topLevelOnly: FindTasksFields.topLevelOnly.describe('true leaves the subtasks out. Default false: subtasks are included.'),
    sort: FindTasksFields.sort.describe(
      'due (default): due date ascending, no due date last, then priority; priority: urgent first; updated: last change, newest first; created: creation, newest first.',
    ),
    cursor: McpCursor.optional(),
    limit: FindTasksFields.limit.describe('How many tasks per page.'),
  })
  .refine(isSearchPeriodOrdered, { error: 'updatedFrom cannot come after updatedTo', path: ['updatedTo'] })
  .transform(({ priorities, ...others }) => ({
    ...others,
    ...(priorities === undefined ? {} : { priorities: priorities.map((priority) => priority ?? 'none') }),
  }));
export type FindTasksToolInput = z.input<typeof FindTasksToolInput>;

export const McpFindTasksItem = FindTasksItem.extend({
  truncated: z.boolean(),
  overdue: z
    .boolean()
    .describe('true when the task has a due date before today (the today of the response) and is outside the closed group: the same rule as the due.overdue filter.'),
});
export type McpFindTasksItem = z.infer<typeof McpFindTasksItem>;

export const FindTasksToolOutput = z.object({
  items: z.array(McpFindTasksItem),
  today: IsoDate,
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
  trace_id: TraceId,
});
export type FindTasksToolOutput = z.infer<typeof FindTasksToolOutput>;

export const RenameSpaceToolInput = z.object({
  id: SpaceId.describe('The id of the space to rename, as list_hierarchy returned it.'),
  ...RenameStructureInput.shape,
  idempotencyKey: IdempotencyKeyArgument,
});
export type RenameSpaceToolInput = z.input<typeof RenameSpaceToolInput>;
export const RenameSpaceToolOutput = z.object({ id: SpaceId, name: z.string(), ...WriteOutcome });
export type RenameSpaceToolOutput = z.infer<typeof RenameSpaceToolOutput>;

export const RenameFolderToolInput = z.object({
  id: FolderId.describe('The id of the folder to rename, as list_hierarchy returned it.'),
  ...RenameStructureInput.shape,
  idempotencyKey: IdempotencyKeyArgument,
});
export type RenameFolderToolInput = z.input<typeof RenameFolderToolInput>;
export const RenameFolderToolOutput = z.object({ id: FolderId, name: z.string(), ...WriteOutcome });
export type RenameFolderToolOutput = z.infer<typeof RenameFolderToolOutput>;

export const RenameListToolInput = z.object({
  id: ListId.describe('The id of the list to rename, as list_hierarchy returned it.'),
  ...RenameStructureInput.shape,
  idempotencyKey: IdempotencyKeyArgument,
});
export type RenameListToolInput = z.input<typeof RenameListToolInput>;
export const RenameListToolOutput = z.object({ id: ListId, name: z.string(), ...WriteOutcome });
export type RenameListToolOutput = z.infer<typeof RenameListToolOutput>;

export const RenameDocToolInput = z.object({
  doc: DocIdOrRef.describe('The doc to rename: its id (UUID) or its ref (DOC-12).'),
  ...RenameDocInput.shape,
  idempotencyKey: IdempotencyKeyArgument,
});
export type RenameDocToolInput = z.input<typeof RenameDocToolInput>;
export const RenameDocToolOutput = z.object({ id: DocId, ref: DocRef, title: z.string(), revision: z.int().min(1), ...WriteOutcome });
export type RenameDocToolOutput = z.infer<typeof RenameDocToolOutput>;

export const AttachFileToolInput = AgentAttachFileInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type AttachFileToolInput = z.input<typeof AttachFileToolInput>;
export const AttachFileToolOutput = AgentAttachFileResponse.extend(WriteOutcome);
export type AttachFileToolOutput = z.infer<typeof AttachFileToolOutput>;

export const DetachFileToolInput = AgentDetachFileInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type DetachFileToolInput = z.input<typeof DetachFileToolInput>;
export const DetachFileToolOutput = AgentDetachFileResponse.extend(WriteOutcome);
export type DetachFileToolOutput = z.infer<typeof DetachFileToolOutput>;

export const UploadAttachmentToolInput = AgentUploadAttachmentInput.extend({ idempotencyKey: IdempotencyKeyArgument });
export type UploadAttachmentToolInput = z.input<typeof UploadAttachmentToolInput>;
export const UploadAttachmentToolOutput = AgentAttachFileResponse.extend(WriteOutcome);
export type UploadAttachmentToolOutput = z.infer<typeof UploadAttachmentToolOutput>;

export const BeginUploadToolInput = AgentBeginUploadInput;
export type BeginUploadToolInput = z.input<typeof BeginUploadToolInput>;
export const BeginUploadToolOutput = z.object({
  uploadUrl: z.url(),
  method: z.literal('POST'),
  expiresAt: IsoDateTime,
  maxBytes: z.int().min(1).max(ATTACHMENT_MAX_BYTES),
  ownerRef: AttachmentTargetRef,
  name: z.string(),
  trace_id: TraceId,
});
export type BeginUploadToolOutput = z.infer<typeof BeginUploadToolOutput>;

export const BeginDownloadToolInput = AgentFileReadInput;
export type BeginDownloadToolInput = z.input<typeof BeginDownloadToolInput>;
export const BeginDownloadToolOutput = z.object({
  downloadUrl: z.url(),
  method: z.literal('GET'),
  expiresAt: IsoDateTime,
  file: McpFileSummary,
  trace_id: TraceId,
});
export type BeginDownloadToolOutput = z.infer<typeof BeginDownloadToolOutput>;

export const ReadAttachmentToolInput = AgentFileReadInput.extend({ cursor: McpCursor.optional() });
export type ReadAttachmentToolInput = z.input<typeof ReadAttachmentToolInput>;
export const ReadAttachmentToolOutput = z.object({
  file: McpFileSummary,
  extraction: FileTextExtraction,
  truncated: z.boolean(),
  text: z.string(),
  offset: z.int().min(0),
  totalLength: z.int().min(0),
  nextCursor: z.string().nullable(),
  trace_id: TraceId,
});
export type ReadAttachmentToolOutput = z.infer<typeof ReadAttachmentToolOutput>;

export const EditDocToolInput = z
  .object({
    doc: DocIdOrRef.describe('The doc to edit: its id (UUID) or its ref (DOC-12).'),
    ...EditDocFieldsShape,
    idempotencyKey: IdempotencyKeyArgument,
  })
  .superRefine(refineEditDocFields);
export type EditDocToolInput = z.input<typeof EditDocToolInput>;
export const EditDocToolOutput = EditDocResponse.extend(WriteOutcome);
export type EditDocToolOutput = z.infer<typeof EditDocToolOutput>;

export const DocLifecycleToolInput = z.object({
  ref: DocIdOrRef.describe('The doc: its id (UUID) or its ref (DOC-12), as list_docs or search returned it.'),
  idempotencyKey: IdempotencyKeyArgument,
});
export type DocLifecycleToolInput = z.input<typeof DocLifecycleToolInput>;

export const DocLifecycleToolOutput = AgentDocLifecycleResponse.extend(WriteOutcome);
export type DocLifecycleToolOutput = z.infer<typeof DocLifecycleToolOutput>;

export const ArchiveDocToolInput = DocLifecycleToolInput;
export type ArchiveDocToolInput = DocLifecycleToolInput;
export const ArchiveDocToolOutput = DocLifecycleToolOutput;
export type ArchiveDocToolOutput = DocLifecycleToolOutput;
export const DeleteDocToolInput = DocLifecycleToolInput;
export type DeleteDocToolInput = DocLifecycleToolInput;
export const DeleteDocToolOutput = DocLifecycleToolOutput;
export type DeleteDocToolOutput = DocLifecycleToolOutput;
export const RestoreDocToolInput = DocLifecycleToolInput;
export type RestoreDocToolInput = DocLifecycleToolInput;
export const RestoreDocToolOutput = DocLifecycleToolOutput;
export type RestoreDocToolOutput = DocLifecycleToolOutput;
export const RestoreDocFromTrashToolInput = DocLifecycleToolInput;
export type RestoreDocFromTrashToolInput = DocLifecycleToolInput;
export const RestoreDocFromTrashToolOutput = DocLifecycleToolOutput;
export type RestoreDocFromTrashToolOutput = DocLifecycleToolOutput;

const beforeNeighbor = (kind: string) =>
  `The ${kind} that sits right before the moved one, as list_hierarchy orders them; absent or null at the start. With only this one, the ${kind} goes right after it.`;
const afterNeighbor = (kind: string) =>
  `The ${kind} that sits right after the moved one, as list_hierarchy orders them; absent or null at the end. With only this one, the ${kind} goes right before it.`;

export const MoveFolderToolInput = z.object({
  id: FolderId.describe('The id of the folder to move (with its whole subtree), as list_hierarchy returned it.'),
  spaceId: SpaceId.describe('The destination space.'),
  parentFolderId: FolderId.nullable().describe('The destination parent folder, in the destination space; null for the first level of the space.'),
  beforeFolderId: FolderId.nullable().optional().describe(beforeNeighbor('folder')),
  afterFolderId: FolderId.nullable().optional().describe(afterNeighbor('folder')),
  idempotencyKey: IdempotencyKeyArgument,
});
export type MoveFolderToolInput = z.input<typeof MoveFolderToolInput>;
export const MoveFolderToolOutput = AgentMoveFolderResponse.extend(WriteOutcome);
export type MoveFolderToolOutput = z.infer<typeof MoveFolderToolOutput>;

export const MoveListToolInput = z.object({
  id: ListId.describe('The id of the list to move, as list_hierarchy returned it.'),
  spaceId: SpaceId.describe('The destination space.'),
  folderId: FolderId.nullable().describe('The destination folder, in the destination space; null directly in the space.'),
  beforeListId: ListId.nullable().optional().describe(beforeNeighbor('list')),
  afterListId: ListId.nullable().optional().describe(afterNeighbor('list')),
  idempotencyKey: IdempotencyKeyArgument,
});
export type MoveListToolInput = z.input<typeof MoveListToolInput>;
export const MoveListToolOutput = AgentMoveListResponse.extend(WriteOutcome);
export type MoveListToolOutput = z.infer<typeof MoveListToolOutput>;

export const MoveDocToolInput = z.object({
  doc: DocIdOrRef.describe('The doc to move: its id (UUID) or its ref (DOC-12).'),
  location: DocLocation.describe('The destination of the doc: a space, a folder or a list (kind and id, from list_hierarchy).'),
  beforeDocId: DocIdOrRef.nullable()
    .optional()
    .describe('The doc that sits right before the moved one (its id or its ref, DOC-7), as list_docs with order manual orders them; absent or null at the start. With only this one, the doc goes right after it.'),
  afterDocId: DocIdOrRef.nullable()
    .optional()
    .describe('The doc that sits right after the moved one (its id or its ref, DOC-7), as list_docs with order manual orders them; absent or null at the end. With only this one, the doc goes right before it.'),
  idempotencyKey: IdempotencyKeyArgument,
});
export type MoveDocToolInput = z.input<typeof MoveDocToolInput>;
export const MoveDocToolOutput = AgentMoveDocResponse.extend(WriteOutcome);
export type MoveDocToolOutput = z.infer<typeof MoveDocToolOutput>;

export const ReorderSpaceToolInput = z.object({
  id: SpaceId.describe('The id of the space to reorder among the spaces of the workspace, as list_hierarchy returned it.'),
  beforeSpaceId: SpaceId.nullable().optional().describe(beforeNeighbor('space')),
  afterSpaceId: SpaceId.nullable().optional().describe(afterNeighbor('space')),
  idempotencyKey: IdempotencyKeyArgument,
});
export type ReorderSpaceToolInput = z.input<typeof ReorderSpaceToolInput>;
export const ReorderSpaceToolOutput = AgentReorderSpaceResponse.extend(WriteOutcome);
export type ReorderSpaceToolOutput = z.infer<typeof ReorderSpaceToolOutput>;

export const MCP_DOC_VERSIONS_PAGE_DEFAULT = 20;

export const McpDocVersionOrigin = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session'), sessionId: AgentSessionId, sessionName: z.string() }),
  z.strictObject({ kind: z.literal('brain') }),
  z.strictObject({ kind: z.literal('restore'), versionId: DocVersionId, seq: z.int().min(1), createdAt: IsoDateTime }),
  z.strictObject({ kind: z.literal('none') }),
]);
export type McpDocVersionOrigin = z.infer<typeof McpDocVersionOrigin>;

export const McpDocVersion = z.strictObject({
  id: DocVersionId,
  seq: z.int().min(1),
  via: DocVersionVia,
  authors: z.array(DocVersionAuthor),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  summary: DocVersionSummary,
  origin: McpDocVersionOrigin,
  current: z.boolean(),
});
export type McpDocVersion = z.infer<typeof McpDocVersion>;

const DocArgument = DocIdOrRef.describe('The doc: its id (UUID) or its ref (DOC-12).');

export const ListDocVersionsToolInput = z.object({
  doc: DocArgument,
  cursor: McpCursor.optional(),
  limit: z
    .int()
    .min(1)
    .max(DOC_VERSION_PAGE_SIZE)
    .default(MCP_DOC_VERSIONS_PAGE_DEFAULT)
    .describe(`How many versions per page (1 to ${String(DOC_VERSION_PAGE_SIZE)}).`),
});
export type ListDocVersionsToolInput = z.input<typeof ListDocVersionsToolInput>;

export const ListDocVersionsToolOutput = z.object({
  items: z.array(McpDocVersion),
  nextCursor: z.string().nullable(),
  current: DocVersionId.nullable(),
  trace_id: TraceId,
});
export type ListDocVersionsToolOutput = z.infer<typeof ListDocVersionsToolOutput>;

export const GetDocVersionToolInput = z.object({
  doc: DocArgument,
  versionId: DocVersionId.describe('The version id, as list_doc_versions returned it.'),
  compare: DocVersionCompare.default('previous').describe('previous (the default: what changed in this version) or current (what restoring it would change now).'),
  cursor: McpCursor.optional().describe('To continue the passages: the nextCursor from the previous response (the text is not repeated).'),
  offset: z.int().min(0).optional().describe('To continue the text: the nextOffset from the previous response (UTF-16 units of the Markdown).'),
});
export type GetDocVersionToolInput = z.input<typeof GetDocVersionToolInput>;

export const McpDocVersionText = z.object({
  offset: z.int().min(0),
  end: z.int().min(0),
  length: z.int().min(0),
  contentMd: z.string(),
});
export type McpDocVersionText = z.infer<typeof McpDocVersionText>;

export const GetDocVersionToolOutput = z.object({
  version: McpDocVersion,
  compare: DocVersionCompare,
  comparedWith: DocVersionId.nullable(),
  text: McpDocVersionText.nullable(),
  nextOffset: z.int().min(0).nullable(),
  hunks: z.array(DocVersionHunk),
  hunkCount: z.int().min(0),
  hunkStart: z
    .int()
    .min(0)
    .describe('The index (from 0) of the first passage of this page among all hunkCount passages: this page has passages hunkStart + 1 to hunkStart + hunks.length.'),
  nextCursor: z.string().nullable(),
  trace_id: TraceId,
});
export type GetDocVersionToolOutput = z.infer<typeof GetDocVersionToolOutput>;
