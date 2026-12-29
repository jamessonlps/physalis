import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { createDocRoute, createDocHandler, listDocsRoute, listDocsHandler, getDocRoute, getDocHandler, renameDocRoute, renameDocHandler, moveDocRoute, moveDocHandler } from './routes.ts';
import { archiveDocRoute, archiveDocHandler, restoreDocRoute, restoreDocHandler, listArchivedDocsRoute, listArchivedDocsHandler } from './archive.ts';
import { listDocVersionsRoute, listDocVersionsHandler, readDocVersionRoute, readDocVersionHandler, restoreDocVersionRoute, restoreDocVersionHandler, readDocRestoreRoute, readDocRestoreHandler } from './versions.ts';
import { listDocReferencesRoute, listDocReferencesHandler } from './references.ts';
import { deleteDocRoute, deleteDocHandler, restoreDocFromTrashRoute, restoreDocFromTrashHandler, purgeTrashedDocRoute, purgeTrashedDocHandler } from './trash.ts';

export function registerDocsModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...createDocRoute, middleware: session }, createDocHandler(deps));
  app.openapi({ ...listDocsRoute, middleware: session }, listDocsHandler(deps));
  app.openapi({ ...getDocRoute, middleware: session }, getDocHandler(deps));
  app.openapi({ ...renameDocRoute, middleware: session }, renameDocHandler(deps));
  app.openapi({ ...moveDocRoute, middleware: session }, moveDocHandler(deps));
  app.openapi({ ...restoreDocRoute, middleware: session }, restoreDocHandler(deps));
  app.openapi({ ...listArchivedDocsRoute, middleware: session }, listArchivedDocsHandler(deps));
  app.openapi({ ...archiveDocRoute, middleware: session }, archiveDocHandler(deps));
  app.openapi({ ...deleteDocRoute, middleware: session }, deleteDocHandler(deps));
  app.openapi({ ...restoreDocFromTrashRoute, middleware: session }, restoreDocFromTrashHandler(deps));
  app.openapi({ ...purgeTrashedDocRoute, middleware: session }, purgeTrashedDocHandler(deps));
  app.openapi({ ...listDocVersionsRoute, middleware: session }, listDocVersionsHandler(deps));
  app.openapi({ ...readDocVersionRoute, middleware: session }, readDocVersionHandler(deps));
  app.openapi({ ...restoreDocVersionRoute, middleware: session }, restoreDocVersionHandler(deps));
  app.openapi({ ...readDocRestoreRoute, middleware: session }, readDocRestoreHandler(deps));
  app.openapi({ ...listDocReferencesRoute, middleware: session }, listDocReferencesHandler(deps));
}
