import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../deps.ts';
import { requireSession } from '../middleware/require-session.ts';

export type AppOpenApi = OpenAPIHono<AppEnv>;

export function sessionMiddleware(deps: AppDeps) {
  return [requireSession(deps)];
}
