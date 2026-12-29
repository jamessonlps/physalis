import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import {
  archiveTasksHandler,
  archiveTasksRoute,
  listArchivedTasksHandler,
  listArchivedTasksRoute,
  restoreTasksHandler,
  restoreTasksRoute,
} from './archive.ts';
import { bulkUpdateTasksHandler, bulkUpdateTasksRoute, undoBulkUpdateTasksHandler, undoBulkUpdateTasksRoute } from './bulk.ts';
import {
  moveTasksHandler,
  moveTasksRoute,
  setTaskParentHandler,
  setTaskParentRoute,
  undoMoveTasksHandler,
  undoMoveTasksRoute,
} from './organize.ts';
import {
  listSubtasksHandler,
  listSubtasksRoute,
  listTaskActivityHandler,
  listTaskActivityRoute,
  listTasksHandler,
  listTasksRoute,
  myWorkHandler,
  myWorkRoute,
} from './reads.ts';
import { getTaskRecurrenceHandler, getTaskRecurrenceRoute, setTaskRecurrenceHandler, setTaskRecurrenceRoute } from './task-recurrence.ts';
import {
  createTaskHandler,
  createTaskRoute,
  getTaskHandler,
  getTaskRoute,
  reorderTaskHandler,
  reorderTaskRoute,
  updateTaskHandler,
  updateTaskRoute,
} from './tasks.ts';
import {
  deleteTaskHandler,
  deleteTaskRoute,
  listTrashHandler,
  listTrashRoute,
  purgeTrashedTaskHandler,
  purgeTrashedTaskRoute,
  restoreFromTrashHandler,
  restoreFromTrashRoute,
} from './trash.ts';

export function registerTasksModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...createTaskRoute, middleware: session }, createTaskHandler(deps));
  app.openapi({ ...getTaskRoute, middleware: session }, getTaskHandler(deps));
  app.openapi({ ...updateTaskRoute, middleware: session }, updateTaskHandler(deps));
  app.openapi({ ...reorderTaskRoute, middleware: session }, reorderTaskHandler(deps));
  app.openapi({ ...moveTasksRoute, middleware: session }, moveTasksHandler(deps));
  app.openapi({ ...undoMoveTasksRoute, middleware: session }, undoMoveTasksHandler(deps));
  app.openapi({ ...setTaskParentRoute, middleware: session }, setTaskParentHandler(deps));
  app.openapi({ ...bulkUpdateTasksRoute, middleware: session }, bulkUpdateTasksHandler(deps));
  app.openapi({ ...undoBulkUpdateTasksRoute, middleware: session }, undoBulkUpdateTasksHandler(deps));
  app.openapi({ ...archiveTasksRoute, middleware: session }, archiveTasksHandler(deps));
  app.openapi({ ...restoreTasksRoute, middleware: session }, restoreTasksHandler(deps));
  app.openapi({ ...listArchivedTasksRoute, middleware: session }, listArchivedTasksHandler(deps));
  app.openapi({ ...deleteTaskRoute, middleware: session }, deleteTaskHandler(deps));
  app.openapi({ ...restoreFromTrashRoute, middleware: session }, restoreFromTrashHandler(deps));
  app.openapi({ ...listTrashRoute, middleware: session }, listTrashHandler(deps));
  app.openapi({ ...purgeTrashedTaskRoute, middleware: session }, purgeTrashedTaskHandler(deps));
  app.openapi({ ...listTasksRoute, middleware: session }, listTasksHandler(deps));
  app.openapi({ ...listSubtasksRoute, middleware: session }, listSubtasksHandler(deps));
  app.openapi({ ...listTaskActivityRoute, middleware: session }, listTaskActivityHandler(deps));
  app.openapi({ ...myWorkRoute, middleware: session }, myWorkHandler(deps));
  app.openapi({ ...getTaskRecurrenceRoute, middleware: session }, getTaskRecurrenceHandler(deps));
  app.openapi({ ...setTaskRecurrenceRoute, middleware: session }, setTaskRecurrenceHandler(deps));
}
