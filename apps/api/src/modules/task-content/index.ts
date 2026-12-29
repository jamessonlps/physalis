import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import {
  addChecklistItemHandler,
  addChecklistItemRoute,
  createChecklistHandler,
  createChecklistRoute,
  deleteChecklistHandler,
  deleteChecklistItemHandler,
  deleteChecklistItemRoute,
  deleteChecklistRoute,
  listChecklistsHandler,
  listChecklistsRoute,
  renameChecklistHandler,
  renameChecklistRoute,
  reorderChecklistItemsHandler,
  reorderChecklistItemsRoute,
  updateChecklistItemHandler,
  updateChecklistItemRoute,
} from './checklists.ts';
import {
  createCommentHandler,
  createCommentRoute,
  deleteCommentHandler,
  deleteCommentRoute,
  listCommentsHandler,
  listCommentsRoute,
  updateCommentHandler,
  updateCommentRoute,
} from './comments.ts';
import {
  createFieldHandler,
  createFieldRoute,
  deleteFieldHandler,
  deleteFieldRoute,
  listFieldsHandler,
  listFieldsRoute,
  updateFieldHandler,
  updateFieldRoute,
} from './fields.ts';
import {
  createTagHandler,
  createTagRoute,
  deleteTagHandler,
  deleteTagRoute,
  listTagsHandler,
  listTagsRoute,
  listTaskTagsHandler,
  listTaskTagsRoute,
  setTaskTagsHandler,
  setTaskTagsRoute,
  updateTagHandler,
  updateTagRoute,
} from './tags.ts';
import { listTaskFieldsHandler, listTaskFieldsRoute, setTaskFieldsHandler, setTaskFieldsRoute } from './task-fields.ts';
import {
  createTaskLinkHandler,
  createTaskLinkRoute,
  deleteTaskLinkHandler,
  deleteTaskLinkRoute,
  listLinkCandidatesHandler,
  listLinkCandidatesRoute,
  listTaskLinksHandler,
  listTaskLinksRoute,
} from './task-links.ts';
import { createTaskDocLinkHandler, createTaskDocLinkRoute, deleteTaskDocLinkHandler, deleteTaskDocLinkRoute, listTaskDocsHandler, listTaskDocsRoute } from './task-docs.ts';

export function registerTaskContentModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...listTagsRoute, middleware: session }, listTagsHandler(deps));
  app.openapi({ ...createTagRoute, middleware: session }, createTagHandler(deps));
  app.openapi({ ...updateTagRoute, middleware: session }, updateTagHandler(deps));
  app.openapi({ ...deleteTagRoute, middleware: session }, deleteTagHandler(deps));
  app.openapi({ ...listFieldsRoute, middleware: session }, listFieldsHandler(deps));
  app.openapi({ ...createFieldRoute, middleware: session }, createFieldHandler(deps));
  app.openapi({ ...updateFieldRoute, middleware: session }, updateFieldHandler(deps));
  app.openapi({ ...deleteFieldRoute, middleware: session }, deleteFieldHandler(deps));
  app.openapi({ ...listTaskTagsRoute, middleware: session }, listTaskTagsHandler(deps));
  app.openapi({ ...setTaskTagsRoute, middleware: session }, setTaskTagsHandler(deps));
  app.openapi({ ...listTaskFieldsRoute, middleware: session }, listTaskFieldsHandler(deps));
  app.openapi({ ...setTaskFieldsRoute, middleware: session }, setTaskFieldsHandler(deps));
  app.openapi({ ...listTaskLinksRoute, middleware: session }, listTaskLinksHandler(deps));
  app.openapi({ ...createTaskLinkRoute, middleware: session }, createTaskLinkHandler(deps));
  app.openapi({ ...deleteTaskLinkRoute, middleware: session }, deleteTaskLinkHandler(deps));
  app.openapi({ ...listLinkCandidatesRoute, middleware: session }, listLinkCandidatesHandler(deps));
  app.openapi({ ...listTaskDocsRoute, middleware: session }, listTaskDocsHandler(deps));
  app.openapi({ ...createTaskDocLinkRoute, middleware: session }, createTaskDocLinkHandler(deps));
  app.openapi({ ...deleteTaskDocLinkRoute, middleware: session }, deleteTaskDocLinkHandler(deps));
  app.openapi({ ...listCommentsRoute, middleware: session }, listCommentsHandler(deps));
  app.openapi({ ...createCommentRoute, middleware: session }, createCommentHandler(deps));
  app.openapi({ ...updateCommentRoute, middleware: session }, updateCommentHandler(deps));
  app.openapi({ ...deleteCommentRoute, middleware: session }, deleteCommentHandler(deps));
  app.openapi({ ...listChecklistsRoute, middleware: session }, listChecklistsHandler(deps));
  app.openapi({ ...createChecklistRoute, middleware: session }, createChecklistHandler(deps));
  app.openapi({ ...renameChecklistRoute, middleware: session }, renameChecklistHandler(deps));
  app.openapi({ ...deleteChecklistRoute, middleware: session }, deleteChecklistHandler(deps));
  app.openapi({ ...addChecklistItemRoute, middleware: session }, addChecklistItemHandler(deps));
  app.openapi({ ...reorderChecklistItemsRoute, middleware: session }, reorderChecklistItemsHandler(deps));
  app.openapi({ ...updateChecklistItemRoute, middleware: session }, updateChecklistItemHandler(deps));
  app.openapi({ ...deleteChecklistItemRoute, middleware: session }, deleteChecklistItemHandler(deps));
}
