import { describe, expect, it } from 'vitest';
import { parseContext, resolveTraceId } from './context.ts';
import { DomainFailure } from './errors.ts';

const WORKSPACE = '019a0000-0000-7000-8000-000000001001';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

function failureOf(fn: () => unknown): DomainFailure {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure) return error;
    throw error;
  }
  throw new Error('should have thrown DomainFailure');
}

describe('execution context', () => {
  it('accepts workspace and actor, with optional session and trace', () => {
    expect(parseContext({ workspaceId: WORKSPACE, actorId: ACTOR })).toEqual({ workspaceId: WORKSPACE, actorId: ACTOR });
    expect(parseContext({ workspaceId: WORKSPACE, actorId: ACTOR, sessionId: 'sess-1', traceId: TRACE })).toEqual({
      workspaceId: WORKSPACE,
      actorId: ACTOR,
      sessionId: 'sess-1',
      traceId: TRACE,
    });
  });

  it('rejects IDs that are not UUID and a trace outside the W3C format, pointing to context.<field>', () => {
    const failure = failureOf(() => parseContext({ workspaceId: 'ws-1', actorId: ACTOR, traceId: 'ABC' }));

    expect(failure.error).toEqual({
      kind: 'validation',
      issues: [
        { path: ['context', 'workspaceId'], code: 'invalid_format' },
        { path: ['context', 'traceId'], code: 'invalid_format' },
      ],
    });
  });

  it('the activity trace is the context one, otherwise the active span one, and none when the span is the zeroed no-op', () => {
    const fromSpan = 'a'.repeat(32);

    expect(resolveTraceId(TRACE, fromSpan)).toBe(TRACE);
    expect(resolveTraceId(undefined, fromSpan)).toBe(fromSpan);
    expect(resolveTraceId(undefined, '0'.repeat(32))).toBeNull();
  });
});
