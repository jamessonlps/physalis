import './zod-runtime.ts';
import { z } from 'zod';
import { ActorId, ListId, StatusId, TaskId, TaskIdOrRef, TaskRef, WorkspaceId } from './ids.ts';
import { ItemSourceInput, ItemTagNames } from './item-source.ts';

export const TITLE_MAX_LENGTH = 500;

export const DESCRIPTION_MAX_LENGTH = 50_000;

const POSTGRES_INTEGER_MAX = 2_147_483_647;

export const ESTIMATE_MAX_MINUTES = POSTGRES_INTEGER_MAX;

export const REVISION_MAX = POSTGRES_INTEGER_MAX;

export const IDEMPOTENCY_KEY_MAX_LENGTH = 200;

export const TASK_PRIORITIES = ['urgent', 'high', 'normal'] as const;
export const TaskPriority = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPriority>;

export const TASK_TYPES = ['task', 'bug', 'improvement', 'research', 'milestone'] as const;
export const TaskType = z.enum(TASK_TYPES);
export type TaskType = z.infer<typeof TaskType>;

export const IsoDate = z.iso.date().refine((value) => !value.startsWith('0000'));

export const IsoDateTime = z.iso.datetime();

export const IdempotencyKey = z
  .string()
  .min(1)
  .max(IDEMPOTENCY_KEY_MAX_LENGTH)
  .regex(/^[\x21-\x7e]+$/);

export const CreateTaskInput = z.object({
  listId: ListId,
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
  descriptionMd: z.string().max(DESCRIPTION_MAX_LENGTH).nullish(),
  statusId: StatusId.nullish(),
  parentTaskId: TaskId.nullish(),
  taskType: TaskType.nullish(),
  priority: TaskPriority.nullish(),
  startDate: IsoDate.nullish(),
  dueDate: IsoDate.nullish(),
  assigneeActorId: ActorId.nullish(),
  estimateMinutes: z.int().min(0).max(ESTIMATE_MAX_MINUTES).nullish(),
  source: ItemSourceInput.nullish(),
  tags: ItemTagNames.nullish(),
});
export type CreateTaskInput = z.input<typeof CreateTaskInput>;
export type ParsedCreateTaskInput = z.output<typeof CreateTaskInput>;

export const AgentCreateTaskInput = CreateTaskInput.extend({
  parentTaskId: TaskIdOrRef.nullish().describe('The parent task of a subtask: its id (UUID) or its ref (TASK-12). Same list, not archived and top-level.'),
});
export type AgentCreateTaskInput = z.input<typeof AgentCreateTaskInput>;
export type ParsedAgentCreateTaskInput = z.output<typeof AgentCreateTaskInput>;

export const CreateTaskResponse = z.object({
  id: TaskId,
  ref: TaskRef,
  revision: z.int().min(1),
});
export type CreateTaskResponse = z.infer<typeof CreateTaskResponse>;

export const TASK_CHANGE_FIELDS = [
  'title',
  'descriptionMd',
  'statusId',
  'priority',
  'taskType',
  'startDate',
  'dueDate',
  'assigneeActorId',
  'estimateMinutes',
] as const;
export type TaskChangeField = (typeof TASK_CHANGE_FIELDS)[number];

export const TaskChanges = z.strictObject({
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional(),
  descriptionMd: z.string().max(DESCRIPTION_MAX_LENGTH).nullable().optional(),
  statusId: StatusId.optional(),
  priority: TaskPriority.nullable().optional(),
  taskType: TaskType.optional(),
  startDate: IsoDate.nullable().optional(),
  dueDate: IsoDate.nullable().optional(),
  assigneeActorId: ActorId.nullable().optional(),
  estimateMinutes: z.int().min(0).max(ESTIMATE_MAX_MINUTES).nullable().optional(),
});
export type TaskChanges = z.input<typeof TaskChanges>;

export const UpdateTaskInput = z.object({
  taskId: TaskIdOrRef.describe('The task: its id (UUID) or its ref (TASK-12).'),
  expectedRevision: z.int().min(1).max(REVISION_MAX),
  changes: TaskChanges,
});
export type UpdateTaskInput = z.input<typeof UpdateTaskInput>;
export type ParsedUpdateTaskInput = z.output<typeof UpdateTaskInput>;

export const UpdateTaskResponse = CreateTaskResponse.extend({ spawnedRef: TaskRef.nullable() });
export type UpdateTaskResponse = z.infer<typeof UpdateTaskResponse>;

export const ReorderTaskInput = z.object({
  taskId: TaskId,
  expectedRevision: z.int().min(1).max(REVISION_MAX),
  statusId: StatusId.optional(),
  beforeTaskId: TaskId.nullable(),
  afterTaskId: TaskId.nullable(),
});
export type ReorderTaskInput = z.input<typeof ReorderTaskInput>;
export type ParsedReorderTaskInput = z.output<typeof ReorderTaskInput>;

export const ReorderTaskResponse = z.object({
  id: TaskId,
  ref: TaskRef,
  statusId: StatusId,
  revision: z.int().min(1),
  spawnedRef: TaskRef.nullable(),
});
export type ReorderTaskResponse = z.infer<typeof ReorderTaskResponse>;

export const TaskOutput = z.object({
  id: TaskId,
  workspaceId: WorkspaceId,
  ref: TaskRef,
  title: z.string(),
  descriptionMd: z.string(),
  listId: ListId,
  parentTaskId: TaskId.nullable(),
  statusId: StatusId,
  taskType: TaskType,
  priority: TaskPriority.nullable(),
  startDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  assigneeActorId: ActorId.nullable(),
  estimateMinutes: z.int().nullable(),
  position: z.string().min(1),
  revision: z.int().min(1),
  authorActorId: ActorId,
  updatedByActorId: ActorId.nullable(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: IsoDateTime.nullable(),
});
export type TaskOutput = z.infer<typeof TaskOutput>;
