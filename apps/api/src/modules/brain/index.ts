import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { searchTasksRoute, searchTasksHandler, searchRoute, searchHandler } from './search.ts';
import { listMentionCandidatesRoute, listMentionCandidatesHandler } from './mention-candidates.ts';
import { listGoldenReviewRoute, listGoldenReviewHandler, decideGoldenCandidateRoute, decideGoldenCandidateHandler } from './golden.ts';

export function registerBrainModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  app.openapi({ ...searchTasksRoute, middleware: session }, searchTasksHandler(deps));
  app.openapi({ ...searchRoute, middleware: session }, searchHandler(deps));
  app.openapi({ ...listMentionCandidatesRoute, middleware: session }, listMentionCandidatesHandler(deps));
  app.openapi({ ...listGoldenReviewRoute, middleware: session }, listGoldenReviewHandler(deps));
  app.openapi({ ...decideGoldenCandidateRoute, middleware: session }, decideGoldenCandidateHandler(deps));
}
