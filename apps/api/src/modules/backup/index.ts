import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { getBackupRoute, getBackupHandler, updateBackupDestinationRoute, updateBackupDestinationHandler, requestDestinationValidationRoute, requestDestinationValidationHandler, listBackupFoldersRoute, listBackupFoldersHandler } from './routes.ts';

export function registerBackupModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...getBackupRoute, middleware: session }, getBackupHandler(deps));
  app.openapi({ ...updateBackupDestinationRoute, middleware: session }, updateBackupDestinationHandler(deps));
  app.openapi({ ...requestDestinationValidationRoute, middleware: session }, requestDestinationValidationHandler(deps));
  app.openapi({ ...listBackupFoldersRoute, middleware: session }, listBackupFoldersHandler(deps));
}
