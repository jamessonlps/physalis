import { OpenAPIHono } from '@hono/zod-openapi';
import { AiCallError } from '@physalis/ai';
import { createMcpApp } from '@physalis/mcp';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import { BODY_LIMIT_BYTES, type AppDeps, type AppEnv } from './platform/deps.ts';
import { errorLogFields, errorResponse, mappingOf, NO_SUCH_ROUTE, validationMapping } from './platform/http/errors.ts';
import { httpRoute } from './platform/telemetry/http-route.ts';
import { createOauthApp, registerAgentsModule } from './modules/agents/index.ts';
import { registerAiModule } from './modules/ai/index.ts';
import { backupErrorMapper } from './modules/backup/errors.ts';
import { registerBackupModule } from './modules/backup/index.ts';
import { registerBrainModule } from './modules/brain/index.ts';
import { registerChatModule } from './modules/chat/index.ts';
import { registerDocsModule } from './modules/docs/index.ts';
import { registerEventsModule } from './modules/events/index.ts';
import { registerFilesModule } from './modules/files/index.ts';
import { registerGithubModule } from './modules/github/index.ts';
import { registerHierarchyModule } from './modules/hierarchy/index.ts';
import { registerIdentityModule } from './modules/identity/index.ts';
import { registerNotificationsModule } from './modules/notifications/index.ts';
import { registerTaskContentModule } from './modules/task-content/index.ts';
import { registerTasksModule } from './modules/tasks/index.ts';
import { registerHealthRoutes } from './platform/health/index.ts';
import { originGuard } from './platform/middleware/origin-guard.ts';
import { responseValidator } from './platform/middleware/response-validator.ts';
import { securityHeaders } from './platform/middleware/security-headers.ts';
import { traceMiddleware } from './platform/middleware/trace.ts';

const MODULE_ERROR_MAPPERS = [backupErrorMapper];

const UPLOAD_PATH = /^\/workspaces\/[^/]+\/files$/;

export function createApp(deps: AppDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return errorResponse(c, validationMapping(result.target, result.error.issues));
      return undefined;
    },
  });
  app.use('*', securityHeaders());
  app.use('*', traceMiddleware(deps));
  app.use('*', httpRoute());
  if (deps.config.validateResponses) app.use('*', responseValidator(app, deps));
  app.route(
    '/',
    createMcpApp({
      core: deps.core,
      clock: deps.clock,
      logger: deps.logger,
      allowedOrigins: deps.config.mcp.allowedOrigins,
      rateLimitPerMinute: deps.config.mcp.rateLimitPerMinute,
      responseTokenLimit: deps.config.mcp.responseTokenLimit,
    }),
  );
  app.route('/', createOauthApp(deps));
  app.use('*', originGuard(deps.config));
  const limitBody = bodyLimit({
    maxSize: BODY_LIMIT_BYTES,
    onError: () => {
      throw new HTTPException(413);
    },
  });
  app.use(
    '*',
    createMiddleware<AppEnv>((c, next) => (c.req.method === 'POST' && UPLOAD_PATH.test(c.req.path) ? next() : limitBody(c, next))),
  );
  app.notFound((c) => errorResponse(c, NO_SUCH_ROUTE));
  app.onError((error, c) => {
    if (error instanceof AiCallError && error.code === 'aborted') return new Response(null, { status: 499 });
    const mapping = mappingOf(error, MODULE_ERROR_MAPPERS);
    if (mapping.status === 500) deps.logger.error({ trace_id: c.get('traceId'), ...errorLogFields(error) }, 'unexpected error');
    return errorResponse(c, mapping);
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'physalis_session',
    description: 'HttpOnly cookie set by the login.',
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    description: 'The same token as the user session, for CLI and tests. An agent MCP token is not valid here.',
  });

  registerHealthRoutes(app, deps);
  registerIdentityModule(app, deps);
  registerHierarchyModule(app, deps);
  registerTasksModule(app, deps);
  registerTaskContentModule(app, deps);
  registerChatModule(app, deps);
  registerBackupModule(app, deps);
  registerBrainModule(app, deps);
  registerDocsModule(app, deps);
  registerFilesModule(app, deps);
  registerNotificationsModule(app, deps);
  registerAiModule(app, deps);
  registerAgentsModule(app, deps);
  registerGithubModule(app, deps);
  registerEventsModule(app, deps);
  return app;
}
