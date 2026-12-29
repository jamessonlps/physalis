import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import {
  linkPullRequestHandler,
  linkPullRequestRoute,
  listTaskPullRequestsHandler,
  listTaskPullRequestsRoute,
  readGithubSettingsHandler,
  readGithubSettingsRoute,
  removeGithubCredentialHandler,
  removeGithubCredentialRoute,
  setGithubCredentialHandler,
  setGithubCredentialRoute,
  unlinkPullRequestHandler,
  unlinkPullRequestRoute,
} from './routes.ts';

export function registerGithubModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...readGithubSettingsRoute, middleware: session }, readGithubSettingsHandler(deps));
  app.openapi({ ...setGithubCredentialRoute, middleware: session }, setGithubCredentialHandler(deps));
  app.openapi({ ...removeGithubCredentialRoute, middleware: session }, removeGithubCredentialHandler(deps));
  app.openapi({ ...listTaskPullRequestsRoute, middleware: session }, listTaskPullRequestsHandler(deps));
  app.openapi({ ...linkPullRequestRoute, middleware: session }, linkPullRequestHandler(deps));
  app.openapi({ ...unlinkPullRequestRoute, middleware: session }, unlinkPullRequestHandler(deps));
}
