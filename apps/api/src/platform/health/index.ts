import type { AppDeps } from '../deps.ts';
import type { AppOpenApi } from '../http/module-kit.ts';
import { healthHandler, healthLiveHandler, healthLiveRoute, healthReadyHandler, healthReadyRoute, healthRoute } from './routes.ts';

export function registerHealthRoutes(app: AppOpenApi, deps: AppDeps): void {
  app.openapi(healthRoute, healthHandler);
  app.openapi(healthLiveRoute, healthLiveHandler);
  app.openapi(healthReadyRoute, healthReadyHandler(deps));
}
