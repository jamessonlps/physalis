import { ExecutionContext } from '@physalis/contracts';
import { parseOrFail } from './errors.ts';

export function parseContext(value: unknown): ExecutionContext {
  return parseOrFail(ExecutionContext, value, ['context']);
}

const INVALID_TRACE_ID = /^0{32}$/;

export function resolveTraceId(fromContext: string | undefined, fromSpan: string): string | null {
  if (fromContext !== undefined) return fromContext;
  return INVALID_TRACE_ID.test(fromSpan) ? null : fromSpan;
}
