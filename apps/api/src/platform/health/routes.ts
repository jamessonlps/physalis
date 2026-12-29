import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../deps.ts';
import { errorResponse, UNAVAILABLE } from '../http/errors.ts';
import { HealthReadyResponseSchema, HealthResponseSchema } from './schemas.ts';
import { ERROR_RESPONSES } from '../http/route-kit.ts';

export const HEALTH_READY_TIMEOUT_MS = 2000;

export const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['Health'],
  summary: 'Check that the API is up',
  responses: {
    200: { description: 'The API is up.', content: { 'application/json': { schema: HealthResponseSchema } } },
    500: ERROR_RESPONSES.internal,
  },
});

export const healthHandler: RouteHandler<typeof healthRoute, AppEnv> = (c) => c.json({ status: 'ok' as const }, 200);

export const healthLiveRoute = createRoute({
  method: 'get',
  path: '/health/live',
  tags: ['Health'],
  summary: 'Check that the API process responds',
  description: 'Does not touch the database: lets the orchestrator know whether the process needs to be restarted. Writes no log for 2xx responses.',
  responses: {
    200: { description: 'The process responds.', content: { 'application/json': { schema: HealthResponseSchema } } },
    500: ERROR_RESPONSES.internal,
  },
});

export const healthLiveHandler: RouteHandler<typeof healthLiveRoute, AppEnv> = (c) => c.json({ status: 'ok' as const }, 200);

export const healthReadyRoute = createRoute({
  method: 'get',
  path: '/health/ready',
  tags: ['Health'],
  summary: 'Check that the API and the database respond',
  description:
    'Runs a `SELECT 1` on the database with a 2-second deadline. With no answer in time, or with the database down, it returns 503 with the code `unavailable`. ' +
    'Writes no log for 2xx responses; the 503 goes to the log at `warn`, without a body.',
  responses: {
    200: { description: 'The API and the database respond.', content: { 'application/json': { schema: HealthReadyResponseSchema } } },
    500: ERROR_RESPONSES.internal,
    503: ERROR_RESPONSES.unavailable,
  },
});

async function databaseIsUp(deps: AppDeps): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'unavailable'>((resolve) => {
    timer = setTimeout(() => {
      resolve('unavailable');
    }, HEALTH_READY_TIMEOUT_MS);
  });
  try {
    return (await Promise.race([deps.core.ping(HEALTH_READY_TIMEOUT_MS), deadline])) === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function healthReadyHandler(deps: AppDeps): RouteHandler<typeof healthReadyRoute, AppEnv> {
  return async (c) => {
    if (await databaseIsUp(deps)) return c.json({ status: 'ok' as const, database: 'ok' as const }, 200);
    return errorResponse(c, UNAVAILABLE);
  };
}
