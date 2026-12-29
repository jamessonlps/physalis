import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import {
  listFavoritesHandler,
  listFavoritesRoute,
  setListFavoriteHandler,
  setListFavoriteRoute,
  setTaskFavoriteHandler,
  setTaskFavoriteRoute,
  unsetListFavoriteHandler,
  unsetListFavoriteRoute,
  unsetTaskFavoriteHandler,
  unsetTaskFavoriteRoute,
} from './favorites.ts';
import { moveFolderHandler, moveFolderRoute, moveListHandler, moveListRoute, reorderSpaceHandler, reorderSpaceRoute } from './move-structure.ts';
import { hierarchyHandler, hierarchyRoute, listActorsHandler, listActorsRoute } from './reads.ts';
import {
  createStatusHandler,
  createStatusRoute,
  deleteStatusHandler,
  deleteStatusRoute,
  listStatusesHandler,
  listStatusesRoute,
  reorderStatusHandler,
  reorderStatusRoute,
  replaceStatusesHandler,
  replaceStatusesRoute,
  updateStatusHandler,
  updateStatusRoute,
} from './statuses.ts';
import {
  createFolderHandler,
  createFolderRoute,
  createListHandler,
  createListRoute,
  createSpaceHandler,
  createSpaceRoute,
  renameFolderHandler,
  renameFolderRoute,
  renameListHandler,
  renameListRoute,
  renameSpaceHandler,
  renameSpaceRoute,
} from './structure.ts';
import {
  createViewHandler,
  createViewRoute,
  deleteViewHandler,
  deleteViewRoute,
  listViewsHandler,
  listViewsRoute,
  saveOriginViewHandler,
  saveOriginViewRoute,
  updateViewHandler,
  updateViewRoute,
} from './views.ts';

export function registerHierarchyModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...listActorsRoute, middleware: session }, listActorsHandler(deps));
  app.openapi({ ...hierarchyRoute, middleware: session }, hierarchyHandler(deps));
  app.openapi({ ...createSpaceRoute, middleware: session }, createSpaceHandler(deps));
  app.openapi({ ...createFolderRoute, middleware: session }, createFolderHandler(deps));
  app.openapi({ ...createListRoute, middleware: session }, createListHandler(deps));
  app.openapi({ ...renameSpaceRoute, middleware: session }, renameSpaceHandler(deps));
  app.openapi({ ...renameFolderRoute, middleware: session }, renameFolderHandler(deps));
  app.openapi({ ...renameListRoute, middleware: session }, renameListHandler(deps));
  app.openapi({ ...reorderSpaceRoute, middleware: session }, reorderSpaceHandler(deps));
  app.openapi({ ...moveFolderRoute, middleware: session }, moveFolderHandler(deps));
  app.openapi({ ...moveListRoute, middleware: session }, moveListHandler(deps));
  app.openapi({ ...listStatusesRoute, middleware: session }, listStatusesHandler(deps));
  app.openapi({ ...createStatusRoute, middleware: session }, createStatusHandler(deps));
  app.openapi({ ...replaceStatusesRoute, middleware: session }, replaceStatusesHandler(deps));
  app.openapi({ ...updateStatusRoute, middleware: session }, updateStatusHandler(deps));
  app.openapi({ ...reorderStatusRoute, middleware: session }, reorderStatusHandler(deps));
  app.openapi({ ...deleteStatusRoute, middleware: session }, deleteStatusHandler(deps));
  app.openapi({ ...listFavoritesRoute, middleware: session }, listFavoritesHandler(deps));
  app.openapi({ ...setListFavoriteRoute, middleware: session }, setListFavoriteHandler(deps));
  app.openapi({ ...unsetListFavoriteRoute, middleware: session }, unsetListFavoriteHandler(deps));
  app.openapi({ ...setTaskFavoriteRoute, middleware: session }, setTaskFavoriteHandler(deps));
  app.openapi({ ...unsetTaskFavoriteRoute, middleware: session }, unsetTaskFavoriteHandler(deps));
  app.openapi({ ...listViewsRoute, middleware: session }, listViewsHandler(deps));
  app.openapi({ ...createViewRoute, middleware: session }, createViewHandler(deps));
  app.openapi({ ...updateViewRoute, middleware: session }, updateViewHandler(deps));
  app.openapi({ ...deleteViewRoute, middleware: session }, deleteViewHandler(deps));
  app.openapi({ ...saveOriginViewRoute, middleware: session }, saveOriginViewHandler(deps));
}
