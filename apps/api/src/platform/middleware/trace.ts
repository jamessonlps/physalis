import { redactMcpTicketPath } from '@physalis/telemetry';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import { randomBytes } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import type { AppDeps, AppEnv } from '../deps.ts';
import { errorLogFields, errorResponse, INTERNAL } from '../http/errors.ts';

export function requestTraceId(): string {
  const spanContext = trace.getActiveSpan()?.spanContext();
  return spanContext !== undefined && isSpanContextValid(spanContext)
    ? spanContext.traceId
    : randomBytes(16).toString('hex');
}

const QUIET_PROBES: ReadonlySet<string> = new Set(['/health/live', '/health/ready']);

export function traceMiddleware(deps: AppDeps) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const traceId = requestTraceId();
    c.set('traceId', traceId);
    const started = deps.clock.now().getTime();
    try {
      await next();
    } catch (error) {
      deps.logger.error({ trace_id: traceId, ...errorLogFields(error) }, 'unexpected error');
      c.res = errorResponse(c, INTERNAL);
    }
    c.res.headers.set('X-Trace-Id', traceId);
    const probe = c.req.method === 'GET' && QUIET_PROBES.has(c.req.path);
    if (probe && c.res.ok) return;
    deps.logger[probe ? 'warn' : 'info'](
      {
        trace_id: traceId,
        method: c.req.method,
        path: redactMcpTicketPath(c.req.path),
        status: c.res.status,
        duration_ms: deps.clock.now().getTime() - started,
      },
      'request',
    );
  });
}
