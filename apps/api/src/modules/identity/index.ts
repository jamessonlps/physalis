import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import {
  changePasswordHandler,
  changePasswordRoute,
  firstAccessHandler,
  firstAccessRoute,
  firstAccessStatusHandler,
  firstAccessStatusRoute,
  updateProfileHandler,
  updateProfileRoute,
} from './account.ts';
import { loginHandler, loginRoute, logoutHandler, logoutRoute, meHandler, meRoute } from './auth.ts';
import { authProvidersHandler, authProvidersRoute, googleCallbackRoute, googleHandlers, googleStartRoute } from './google.ts';

export function registerIdentityModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  const google = googleHandlers(deps);
  app.openapi(loginRoute, loginHandler(deps));
  app.openapi(firstAccessStatusRoute, firstAccessStatusHandler(deps));
  app.openapi(firstAccessRoute, firstAccessHandler(deps));
  app.openapi(authProvidersRoute, authProvidersHandler(deps));
  app.openapi(googleStartRoute, google.start);
  app.openapi(googleCallbackRoute, google.callback);
  app.openapi({ ...logoutRoute, middleware: session }, logoutHandler(deps));
  app.openapi({ ...meRoute, middleware: session }, meHandler(deps));
  app.openapi({ ...updateProfileRoute, middleware: session }, updateProfileHandler(deps));
  app.openapi({ ...changePasswordRoute, middleware: session }, changePasswordHandler(deps));
}
