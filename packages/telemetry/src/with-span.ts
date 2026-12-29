import { SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api';
import type { Attributes, Span, SpanOptions } from '@opentelemetry/api';
import { z } from 'zod';
import { ATTRIBUTES } from './attributes.ts';
import { isSpanName } from './span-names.ts';
import type { SpanName } from './span-names.ts';
import type { SpanLinkTarget } from './trace-context.ts';

const TRACER_NAME = '@physalis/telemetry';

export interface SpanConventionAttributes {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly feature: string;
}

export type SpanAttributeValue =
  | string
  | number
  | boolean
  | readonly string[]
  | readonly number[]
  | readonly boolean[];

export type SpanAttributesInput = SpanConventionAttributes & {
  readonly [key: string]: SpanAttributeValue | undefined;
};

export interface WithSpanOptions {
  readonly root?: boolean;
  readonly links?: readonly SpanLinkTarget[];
}

export class SpanConventionError extends Error {
  override readonly name = 'SpanConventionError';
}

const conventionSchema = z.looseObject({
  [ATTRIBUTES.workspaceId]: z.string().min(1),
  [ATTRIBUTES.sessionId]: z.string().min(1),
  [ATTRIBUTES.feature]: z.string().min(1),
});

function assertConvention(name: string, attributes: SpanAttributesInput): void {
  if (!isSpanName(name)) {
    throw new SpanConventionError('span name outside the convention: use SPAN_NAMES');
  }
  const result = conventionSchema.safeParse(attributes);
  if (!result.success) {
    const missing = result.error.issues.map((issue) => issue.path.join('.'));
    throw new SpanConventionError(`required attributes missing or empty: ${missing.join(', ')}`);
  }
}

function definedAttributes(attributes: SpanAttributesInput): Attributes {
  const defined: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) defined[key] = value;
  }
  return defined;
}

function spanOptionsOf(attributes: SpanAttributesInput, options: WithSpanOptions): SpanOptions {
  const spanOptions: SpanOptions = { attributes: definedAttributes(attributes) };
  if (options.root === true) spanOptions.root = true;
  if (options.links !== undefined) {
    spanOptions.links = options.links.map(({ traceId, spanId }) => ({
      context: { traceId, spanId, traceFlags: TraceFlags.SAMPLED },
    }));
  }
  return spanOptions;
}

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

export async function withSpan<T>(
  name: SpanName,
  attributes: SpanAttributesInput,
  fn: (span: Span) => T | Promise<T>,
  options: WithSpanOptions = {},
): Promise<T> {
  assertConvention(name, attributes);
  return trace
    .getTracer(TRACER_NAME)
    .startActiveSpan(name, spanOptionsOf(attributes, options), async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        const type = errorTypeOf(error);
        span.recordException({ name: type });
        span.setAttribute(ATTRIBUTES.errorType, type);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
}
