import type {
  ArchiveTasksResponse,
  BulkUpdateTasksResponse,
  CreateTaskResponse,
  DeleteTaskResponse,
  MoveTasksResponse,
  PurgeTrashedTaskResponse,
  ReorderTaskResponse,
  RestoreFromTrashResponse,
  RestoreTasksResponse,
  SetTaskParentResponse,
  SetTaskRecurrenceResponse,
  TaskId,
  TaskOutput,
  TaskRef,
  UndoBulkUpdateTasksResponse,
  UndoMoveTasksResponse,
  UpdateTaskResponse,
} from '@physalis/contracts';

export interface CreateTaskResult {
  readonly response: CreateTaskResponse;
  readonly replayed: boolean;
}

export interface UpdateTaskResult {
  readonly response: UpdateTaskResponse;
  readonly replayed: boolean;
}

export interface CreateTaskAndReadResult {
  readonly task: TaskOutput;
  readonly replayed: boolean;
}

export interface UpdateTaskAndReadResult {
  readonly task: TaskOutput;
  readonly spawnedRef: TaskRef | null;
  readonly replayed: boolean;
}

export interface ReorderTaskResult {
  readonly response: ReorderTaskResponse;
  readonly replayed: boolean;
}

export interface MoveTasksResult {
  readonly response: MoveTasksResponse;
  readonly replayed: boolean;
}

export interface UndoMoveTasksResult {
  readonly response: UndoMoveTasksResponse;
  readonly replayed: boolean;
}

export interface BulkUpdateTasksResult {
  readonly response: BulkUpdateTasksResponse;
  readonly replayed: boolean;
}

export interface UndoBulkUpdateTasksResult {
  readonly response: UndoBulkUpdateTasksResponse;
  readonly replayed: boolean;
}

export interface ArchiveTasksResult {
  readonly response: ArchiveTasksResponse;
  readonly replayed: boolean;
}

export interface RestoreTasksResult {
  readonly response: RestoreTasksResponse;
  readonly replayed: boolean;
}

export interface DeleteTaskResult {
  readonly response: DeleteTaskResponse;
  readonly replayed: boolean;
}

export interface RestoreFromTrashResult {
  readonly response: RestoreFromTrashResponse;
  readonly replayed: boolean;
}

export interface PurgeTrashedTaskResult {
  readonly response: PurgeTrashedTaskResponse;
  readonly replayed: boolean;
}

export interface SetTaskParentResult {
  readonly response: SetTaskParentResponse;
  readonly replayed: boolean;
}

export interface SetTaskRecurrenceResult {
  readonly response: SetTaskRecurrenceResponse;
  readonly replayed: boolean;
}

export interface ResolvedTaskRef {
  readonly id: TaskId;
  readonly ref: string;
}
