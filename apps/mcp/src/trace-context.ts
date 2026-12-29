import { context, isSpanContextValid, trace, type TextMapGetter } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { randomBytes } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import type { McpEnv } from './deps.ts';

const propagator = new W3CTraceContextPropagator();

export const headersGetter: TextMapGetter<Headers> = {
  get: (headers, key) => headers.get(key) ?? undefined,
  keys: (headers) => [...headers.keys()],
};

export function traceContext() {
  return createMiddleware<McpEnv>(async (c, next) => {
    const active = trace.getActiveSpan()?.spanContext();
    const base =
      active !== undefined && isSpanContextValid(active)
        ? context.active()
        : propagator.extract(context.active(), c.req.raw.headers, headersGetter);
    const current = trace.getSpanContext(base);
    const traceId =
      current !== undefined && isSpanContextValid(current)
        ? current.traceId
        : (c.get('traceId') ?? randomBytes(16).toString('hex'));
    c.set('mcpTraceId', traceId);
    await context.with(base, next);
    c.res.headers.set('X-Trace-Id', traceId);
  });
}
