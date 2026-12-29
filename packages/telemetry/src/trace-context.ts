import { isSpanContextValid, trace } from '@opentelemetry/api';

export interface TraceContextIds {
  readonly traceId: string;
  readonly spanId: string;
}

export type SpanLinkTarget = TraceContextIds;

export function currentTraceContext(): TraceContextIds | undefined {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext === undefined || !isSpanContextValid(spanContext)) return undefined;
  return { traceId: spanContext.traceId, spanId: spanContext.spanId };
}
