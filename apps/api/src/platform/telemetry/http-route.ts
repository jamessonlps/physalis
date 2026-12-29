import { setHttpRoute } from '@physalis/telemetry';
import { createMiddleware } from 'hono/factory';
import { routePath } from 'hono/route';
import type { AppEnv } from '../deps.ts';

const WILDCARDS: ReadonlySet<string> = new Set(['*', '/*']);

export function routeModel(path: string): string | undefined {
  return WILDCARDS.has(path) ? undefined : path.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?\??/g, '{$1}');
}

export function httpRoute() {
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    const route = routeModel(routePath(c, -1));
    if (route !== undefined) setHttpRoute(route);
  });
}
