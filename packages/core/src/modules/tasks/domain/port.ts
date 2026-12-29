import type {
  ArchiveTasksInput,
  BulkUpdateTasksInput,
  AgentCreateTaskInput,
  CreateTaskInput,
  DeleteTaskInput,
  ExecutionContextInput,
  FindTasksInput,
  FindTasksOutput,
  ListArchivedTasksInput,
  ListArchivedTasksOutput,
  ListSubtasksOutput,
  ListTaskActivityInput,
  ListTaskActivityOutput,
  ListTasksInput,
  ListTasksOutput,
  ListTrashInput,
  ListTrashOutput,
  MoveTasksInput,
  MyWorkOutput,
  ReorderTaskInput,
  RestoreTasksInput,
  SetTaskParentInput,
  SetTaskRecurrenceInput,
  TaskOutput,
  TaskRecurrenceOutput,
  UndoBulkUpdateTasksInput,
  UndoMoveTasksInput,
  UpdateTaskInput,
} from '@physalis/contracts';

import type { ArchiveTasksResult, BulkUpdateTasksResult, CreateTaskAndReadResult, CreateTaskResult, DeleteTaskResult, MoveTasksResult, PurgeTrashedTaskResult, ReorderTaskResult, ResolvedTaskRef, RestoreFromTrashResult, RestoreTasksResult, SetTaskParentResult, SetTaskRecurrenceResult, UndoBulkUpdateTasksResult, UndoMoveTasksResult, UpdateTaskAndReadResult, UpdateTaskResult } from './results.ts';

export interface TasksCoreBase {
  createTask(context: ExecutionContextInput, input: AgentCreateTaskInput, idempotencyKey: string, now?: Date): Promise<CreateTaskResult>;
  updateTask(context: ExecutionContextInput, input: UpdateTaskInput, idempotencyKey: string, now?: Date): Promise<UpdateTaskResult>;
  reorderTask(context: ExecutionContextInput, input: ReorderTaskInput, idempotencyKey: string, now?: Date): Promise<ReorderTaskResult>;
  getTask(context: ExecutionContextInput, idOrRef: string): Promise<TaskOutput>;
  resolveTaskRefs(context: ExecutionContextInput, refs: readonly string[]): Promise<ResolvedTaskRef[]>;
  listTasks(context: ExecutionContextInput, input: ListTasksInput): Promise<ListTasksOutput>;
  listSubtasks(context: ExecutionContextInput, taskId: string): Promise<ListSubtasksOutput>;
  listTaskActivity(context: ExecutionContextInput, taskId: string, input: ListTaskActivityInput): Promise<ListTaskActivityOutput>;
  getMyWork(context: ExecutionContextInput, today: string, weekStart: string): Promise<MyWorkOutput>;
  getTaskRecurrence(context: ExecutionContextInput, idOrRef: string): Promise<TaskRecurrenceOutput>;
  findTasks(context: ExecutionContextInput, input: FindTasksInput): Promise<FindTasksOutput>;
}

export interface TasksCoreApi {
  createTaskAndRead(context: ExecutionContextInput, input: CreateTaskInput, idempotencyKey: string): Promise<CreateTaskAndReadResult>;
  updateTaskAndRead(context: ExecutionContextInput, input: UpdateTaskInput, idempotencyKey: string): Promise<UpdateTaskAndReadResult>;
  setTaskRecurrence(
    context: ExecutionContextInput,
    taskId: string,
    input: SetTaskRecurrenceInput,
    idempotencyKey: string,
    now?: Date,
  ): Promise<SetTaskRecurrenceResult>;
  moveTasks(context: ExecutionContextInput, input: MoveTasksInput, idempotencyKey: string): Promise<MoveTasksResult>;
  undoMoveTasks(context: ExecutionContextInput, input: UndoMoveTasksInput, idempotencyKey: string): Promise<UndoMoveTasksResult>;
  bulkUpdateTasks(context: ExecutionContextInput, input: BulkUpdateTasksInput, idempotencyKey: string, now?: Date): Promise<BulkUpdateTasksResult>;
  undoBulkUpdateTasks(context: ExecutionContextInput, input: UndoBulkUpdateTasksInput, idempotencyKey: string): Promise<UndoBulkUpdateTasksResult>;
  setTaskParent(context: ExecutionContextInput, input: SetTaskParentInput, idempotencyKey: string): Promise<SetTaskParentResult>;
  archiveTasks(context: ExecutionContextInput, input: ArchiveTasksInput, idempotencyKey: string): Promise<ArchiveTasksResult>;
  restoreTasks(context: ExecutionContextInput, input: RestoreTasksInput, idempotencyKey: string): Promise<RestoreTasksResult>;
  listArchivedTasks(context: ExecutionContextInput, input: ListArchivedTasksInput): Promise<ListArchivedTasksOutput>;
  deleteTask(context: ExecutionContextInput, taskId: string, input: DeleteTaskInput, idempotencyKey: string): Promise<DeleteTaskResult>;
  restoreFromTrash(context: ExecutionContextInput, taskId: string, idempotencyKey: string): Promise<RestoreFromTrashResult>;
  purgeTrashedTask(context: ExecutionContextInput, taskId: string, idempotencyKey: string): Promise<PurgeTrashedTaskResult>;
  listTrash(context: ExecutionContextInput, input: ListTrashInput): Promise<ListTrashOutput>;
}

export interface TasksCore extends TasksCoreBase, TasksCoreApi {}
