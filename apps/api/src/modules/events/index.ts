import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { createEventHub } from './hub.ts';
import { eventsHandler, eventsOriginGuard, eventsRoute } from './routes.ts';

export function registerEventsModule(app: AppOpenApi, deps: AppDeps): void {
  const events = deps.events ?? createEventHub(deps);
  app.openapi({ ...eventsRoute, middleware: [eventsOriginGuard(deps.config), ...sessionMiddleware(deps)] }, eventsHandler(deps, events));
}
