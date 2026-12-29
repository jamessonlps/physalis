import { createTaskAndRead, createTaskOutcome } from './create-task.ts';
import { updateTaskAndRead, updateTaskOutcome } from './update-task.ts';
import { reorderTaskOutcome } from './reorder-task.ts';
import { getTask, resolveTaskRefs } from './read-task.ts';
import { listTasks } from './list-tasks.ts';
import { listSubtasks } from './list-subtasks.ts';
import { listTaskActivity } from './task-activity.ts';
import { getMyWork } from './my-work.ts';
import { findTasks } from './find-tasks.ts';
import { getTaskRecurrence, setTaskRecurrenceOutcome } from './task-recurrence.ts';
import { moveTasksOutcome } from './move-tasks.ts';
import { undoMoveTasksOutcome } from './undo-move.ts';
import { bulkUpdateTasksOutcome } from './bulk-update-tasks.ts';
import { undoBulkUpdateTasksOutcome } from './undo-bulk-update.ts';
import { setTaskParentOutcome } from './set-task-parent.ts';
import { archiveTasksOutcome, restoreTasksOutcome } from './archive-tasks.ts';
import { listArchivedTasks } from './list-archived.ts';
import { deleteTaskOutcome, listTrash, purgeTrashedTaskOutcome, restoreFromTrashOutcome } from './trash.ts';
import type { TasksCore } from '../domain/port.ts';
import { readReaderScope, type CoreDeps } from '../../../shared/persistence/index.ts';

export function createTasksCore({ db, indexing }: Pick<CoreDeps, 'db' | 'indexing'>): TasksCore {
  return {
    createTask: (context, input, idempotencyKey, now) => createTaskOutcome(db, context, input, idempotencyKey, now, indexing),
    updateTask: (context, input, idempotencyKey, now) => updateTaskOutcome(db, context, input, idempotencyKey, now, indexing),
    createTaskAndRead: (context, input, idempotencyKey) => createTaskAndRead(db, context, input, idempotencyKey, undefined, indexing),
    updateTaskAndRead: (context, input, idempotencyKey) => updateTaskAndRead(db, context, input, idempotencyKey, undefined, indexing),
    reorderTask: (context, input, idempotencyKey, now) => reorderTaskOutcome(db, context, input, idempotencyKey, now, indexing),
    getTask: (context, idOrRef) => getTask(db, context, idOrRef),
    resolveTaskRefs: (context, refs) => resolveTaskRefs(db, context, refs),
    listTasks: (context, input) => listTasks(db, context, input),
    listSubtasks: (context, taskId) => listSubtasks(db, context, taskId),
    listTaskActivity: (context, taskId, input) => listTaskActivity(db, context, taskId, input),
    getMyWork: (context, today, weekStart) => getMyWork(db, context, today, weekStart),
    findTasks: (context, input) => findTasks(db, context, input, readReaderScope),
    getTaskRecurrence: (context, idOrRef) => getTaskRecurrence(db, context, idOrRef),
    setTaskRecurrence: (context, taskId, input, idempotencyKey, now) => setTaskRecurrenceOutcome(db, context, taskId, input, idempotencyKey, now),
    moveTasks: (context, input, idempotencyKey) => moveTasksOutcome(db, context, input, idempotencyKey, indexing),
    undoMoveTasks: (context, input, idempotencyKey) => undoMoveTasksOutcome(db, context, input, idempotencyKey, indexing),
    bulkUpdateTasks: (context, input, idempotencyKey, now) => bulkUpdateTasksOutcome(db, context, input, idempotencyKey, now, indexing),
    undoBulkUpdateTasks: (context, input, idempotencyKey) => undoBulkUpdateTasksOutcome(db, context, input, idempotencyKey, indexing),
    setTaskParent: (context, input, idempotencyKey) => setTaskParentOutcome(db, context, input, idempotencyKey, indexing),
    archiveTasks: (context, input, idempotencyKey) => archiveTasksOutcome(db, context, input, idempotencyKey),
    restoreTasks: (context, input, idempotencyKey) => restoreTasksOutcome(db, context, input, idempotencyKey, indexing),
    listArchivedTasks: (context, input) => listArchivedTasks(db, context, input),
    deleteTask: (context, taskId, input, idempotencyKey) => deleteTaskOutcome(db, context, taskId, input, idempotencyKey),
    restoreFromTrash: (context, taskId, idempotencyKey) => restoreFromTrashOutcome(db, context, taskId, idempotencyKey, indexing),
    purgeTrashedTask: (context, taskId, idempotencyKey) => purgeTrashedTaskOutcome(db, context, taskId, idempotencyKey),
    listTrash: (context, input) => listTrash(db, context, input),
  };
}
