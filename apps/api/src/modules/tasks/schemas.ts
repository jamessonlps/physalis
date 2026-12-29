import {
  BulkUpdateTasksInput,
  BulkUpdateTasksResponse,
  CreateTaskInput,
  ListSubtasksOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  MoveTasksInput,
  MoveTasksResponse,
  MyWorkGroup,
  MyWorkOutput,
  ReorderTaskInput,
  ReorderTaskResponse,
  SetTaskParentInput,
  SetTaskParentResponse,
  TaskOutput,
  TaskRef,
  TaskSummary,
  UndoBulkUpdateTasksInput,
  UndoBulkUpdateTasksResponse,
  UndoMoveTasksInput,
  UndoMoveTasksResponse,
  UpdateTaskInput,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const CreateTaskInputSchema = CreateTaskInput.extend({}).openapi('CreateTaskInput');
export const TaskOutputSchema = TaskOutput.extend({}).openapi('TaskOutput');
export const UpdatedTaskOutputSchema = TaskOutput.extend({ spawnedRef: TaskRef.nullable() }).openapi('UpdatedTaskOutput');
export const UpdateTaskBodySchema = UpdateTaskInput.omit({ taskId: true }).openapi('UpdateTaskBody');
export const ReorderTaskBodySchema = ReorderTaskInput.omit({ taskId: true }).openapi('ReorderTaskBody');
export const ReorderTaskResponseSchema = ReorderTaskResponse.extend({}).openapi('ReorderTaskResponse');
export const MoveTasksInputSchema = MoveTasksInput.extend({}).openapi('MoveTasksInput');
export const MoveTasksResponseSchema = MoveTasksResponse.extend({}).openapi('MoveTasksResponse');
export const UndoMoveTasksInputSchema = UndoMoveTasksInput.extend({}).openapi('UndoMoveTasksInput');
export const UndoMoveTasksResponseSchema = UndoMoveTasksResponse.extend({}).openapi('UndoMoveTasksResponse');
export const SetTaskParentBodySchema = SetTaskParentInput.omit({ taskId: true }).openapi('SetTaskParentBody');
export const SetTaskParentResponseSchema = SetTaskParentResponse.extend({}).openapi('SetTaskParentResponse');
export const BulkUpdateTasksInputSchema = BulkUpdateTasksInput.extend({}).openapi('BulkUpdateTasksInput');
export const BulkUpdateTasksResponseSchema = BulkUpdateTasksResponse.extend({}).openapi('BulkUpdateTasksResponse');
export const UndoBulkUpdateTasksInputSchema = UndoBulkUpdateTasksInput.extend({}).openapi('UndoBulkUpdateTasksInput');
export const UndoBulkUpdateTasksResponseSchema = UndoBulkUpdateTasksResponse.extend({}).openapi('UndoBulkUpdateTasksResponse');
export const TaskSummarySchema = TaskSummary.extend({}).openapi('TaskSummary');
const TaskSummaries = z.array(TaskSummarySchema);
export const ListTasksOutputSchema = ListTasksOutput.extend({ items: TaskSummaries }).openapi('ListTasksOutput');
export const ListSubtasksOutputSchema = ListSubtasksOutput.extend({ items: TaskSummaries }).openapi('ListSubtasksOutput');
export const ListTaskActivityOutputSchema = ListTaskActivityOutput.extend({}).openapi('ListTaskActivityOutput');
const MyWorkGroupSchema = MyWorkGroup.extend({ items: TaskSummaries }).openapi('MyWorkGroup');
export const MyWorkOutputSchema = MyWorkOutput.extend({ overdue: MyWorkGroupSchema, week: MyWorkGroupSchema, done: MyWorkGroupSchema })
  .describe(
    'The week from Sunday (weekStart) to Saturday (weekEnd), inclusive, in three groups with no task in two: ' +
      'overdue (open, due before the earlier of weekStart and today), week (open, due in the week) and done (closed, due in the week).',
  )
  .openapi('MyWorkOutput');
