import type { OpenAPIHono } from '@hono/zod-openapi';
import { createMiddleware } from 'hono/factory';
import { routePath } from 'hono/route';
import { ZodType } from 'zod';
import type { AppDeps, AppEnv } from '../deps.ts';

export class ResponseContractError extends Error {
  override readonly name = 'ResponseContractError';
}

type ResponseSchemas = ReadonlyMap<string, ReadonlyMap<string, ZodType | undefined>>;

function honoPath(openApiPath: string): string {
  return openApiPath.replace(/\{([^}]+)\}/g, ':$1');
}

function responseSchemas(app: OpenAPIHono<AppEnv>): ResponseSchemas {
  const routes = new Map<string, ReadonlyMap<string, ZodType | undefined>>();
  for (const definition of app.openAPIRegistry.definitions) {
    if (definition.type !== 'route') continue;
    const { route } = definition;
    const statuses = new Map<string, ZodType | undefined>();
    for (const [status, response] of Object.entries(route.responses)) {
      const media = 'content' in response ? response.content['application/json'] : undefined;
      const schema: unknown = media === undefined ? undefined : Reflect.get(media, 'schema');
      statuses.set(status, schema instanceof ZodType ? schema : undefined);
    }
    routes.set(`${route.method.toUpperCase()} ${honoPath(route.path)}`, statuses);
  }
  return routes;
}

export function responseValidator(app: OpenAPIHono<AppEnv>, deps: AppDeps) {
  let schemas: ResponseSchemas | undefined;
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    schemas ??= responseSchemas(app);
    const declared = schemas.get(`${c.req.method} ${routePath(c, -1)}`);
    if (declared === undefined) return;
    const status = String(c.res.status);
    const problems: string[] = [];
    if (!declared.has(status)) {
      problems.push('status not declared');
    } else {
      const schema = declared.get(status);
      if (schema !== undefined) {
        const result = schema.safeParse(await c.res.clone().json());
        if (!result.success) problems.push(...result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.code}`));
      }
    }
    if (problems.length > 0) {
      deps.logger.error(
        { trace_id: c.get('traceId'), method: c.req.method, route: routePath(c, -1), status: c.res.status, problems },
        'response outside the contract',
      );
      throw new ResponseContractError('response outside the route contract');
    }
  });
}
