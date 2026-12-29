import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { createConnectionHandler, createConnectionRoute, getConnectionHandler, getConnectionRoute, listConnectionsHandler, listConnectionsRoute, revokeConnectionHandler, revokeConnectionRoute, updateConnectionHandler, updateConnectionRoute } from './connections.ts';
import { listAgentSessionsRoute, listAgentSessionsHandler, getAgentSessionRoute, getAgentSessionHandler, listSessionWritesRoute, listSessionWritesHandler } from './sessions.ts';
import { listPlansRoute, listPlansHandler, getPlanRoute, getPlanHandler, approvePlanRoute, approvePlanHandler, rejectPlanRoute, rejectPlanHandler } from './plans.ts';
import { getLatestImportRoute, getLatestImportHandler, retryFailedImportRoute, retryFailedImportHandler, retryImportNoteRoute, retryImportNoteHandler } from './imports.ts';
import { previewUndoRoute, previewUndoHandler, undoSessionRoute, undoSessionHandler } from './undo.ts';
import { approveOauthRequestHandler, approveOauthRequestRoute, denyOauthRequestHandler, denyOauthRequestRoute, getOauthRequestHandler, getOauthRequestRoute } from './oauth/consent.ts';

export { createClientMetadataFetcher } from './oauth/client-metadata.ts';
export { createOauthApp } from './oauth/protocol.ts';

export function registerAgentsModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...listConnectionsRoute, middleware: session }, listConnectionsHandler(deps));
  app.openapi({ ...createConnectionRoute, middleware: session }, createConnectionHandler(deps));
  app.openapi({ ...getConnectionRoute, middleware: session }, getConnectionHandler(deps));
  app.openapi({ ...updateConnectionRoute, middleware: session }, updateConnectionHandler(deps));
  app.openapi({ ...revokeConnectionRoute, middleware: session }, revokeConnectionHandler(deps));
  app.openapi({ ...listAgentSessionsRoute, middleware: session }, listAgentSessionsHandler(deps));
  app.openapi({ ...getAgentSessionRoute, middleware: session }, getAgentSessionHandler(deps));
  app.openapi({ ...listSessionWritesRoute, middleware: session }, listSessionWritesHandler(deps));
  app.openapi({ ...listPlansRoute, middleware: session }, listPlansHandler(deps));
  app.openapi({ ...getPlanRoute, middleware: session }, getPlanHandler(deps));
  app.openapi({ ...approvePlanRoute, middleware: session }, approvePlanHandler(deps));
  app.openapi({ ...rejectPlanRoute, middleware: session }, rejectPlanHandler(deps));
  app.openapi({ ...getLatestImportRoute, middleware: session }, getLatestImportHandler(deps));
  app.openapi({ ...retryFailedImportRoute, middleware: session }, retryFailedImportHandler(deps));
  app.openapi({ ...retryImportNoteRoute, middleware: session }, retryImportNoteHandler(deps));
  app.openapi({ ...previewUndoRoute, middleware: session }, previewUndoHandler(deps));
  app.openapi({ ...undoSessionRoute, middleware: session }, undoSessionHandler(deps));
  app.openapi({ ...getOauthRequestRoute, middleware: session }, getOauthRequestHandler(deps));
  app.openapi({ ...approveOauthRequestRoute, middleware: session }, approveOauthRequestHandler(deps));
  app.openapi({ ...denyOauthRequestRoute, middleware: session }, denyOauthRequestHandler(deps));
}
