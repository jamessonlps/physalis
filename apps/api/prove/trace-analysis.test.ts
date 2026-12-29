import { describe, expect, it } from 'vitest';
import { analyzeCreateTaskTrace, missingInTrace, type TraceSpan } from './trace-analysis.ts';

const TRACE = 'a'.repeat(32);
const OTHER_TRACE = 'b'.repeat(32);

function span(overrides: Partial<TraceSpan> & Pick<TraceSpan, 'spanId'>): TraceSpan {
  return { traceId: TRACE, parentSpanId: undefined, name: 'x', kind: 'SPAN_KIND_INTERNAL', scope: '', attributes: {}, ...overrides };
}

const post = span({
  spanId: '01',
  name: 'POST',
  kind: 'SPAN_KIND_SERVER',
  attributes: { 'http.request.method': 'POST', 'url.path': '/workspaces/019a0000-0000-7000-8000-0000000007d1/tasks' },
});
const create = span({ spanId: '02', parentSpanId: '01', name: 'task.create' });
const query = span({ spanId: '03', parentSpanId: '02', name: 'pg.query:INSERT prove', kind: 'SPAN_KIND_CLIENT', attributes: { 'db.system.name': 'postgresql' } });

describe('analyzeCreateTaskTrace', () => {
  it('closes the chain when the SQL descends from task.create and it descends from the POST', () => {
    expect(analyzeCreateTaskTrace([post, create, query], TRACE)).toEqual({ hasHttp: true, hasDomain: true, hasSql: true, chainOk: true });
  });

  it('closes the chain even when there is an intermediate span between task.create and the SQL', () => {
    const middle = span({ spanId: '04', parentSpanId: '02' });
    const deep = { ...query, parentSpanId: '04' };
    expect(analyzeCreateTaskTrace([post, create, middle, deep], TRACE).chainOk).toBe(true);
  });

  it('does not close the chain when the SQL is a sibling of task.create, a child of the POST', () => {
    const sibling = { ...query, parentSpanId: '01' };
    const verdict = analyzeCreateTaskTrace([post, create, sibling], TRACE);
    expect(verdict).toEqual({ hasHttp: true, hasDomain: true, hasSql: true, chainOk: false });
    expect(missingInTrace(verdict)).toEqual(['the HTTP > task.create > SQL chain (parent and child)']);
  });

  it('does not close the chain when task.create does not descend from the POST span', () => {
    const orphan = { ...create, parentSpanId: undefined };
    expect(analyzeCreateTaskTrace([post, orphan, query], TRACE).chainOk).toBe(false);
  });

  it('does not mistake the login span or a GET for the create-task POST', () => {
    const login = { ...post, spanId: '10', attributes: { 'http.request.method': 'POST', 'url.path': '/auth/login' } };
    const get = { ...post, spanId: '11', attributes: { 'http.request.method': 'GET', 'url.path': '/workspaces/w1/tasks' } };
    const client = { ...post, spanId: '12', kind: 'SPAN_KIND_CLIENT' };
    expect(analyzeCreateTaskTrace([login, get, client], TRACE).hasHttp).toBe(false);
  });

  it('only counts an SQL span with db.system.name postgresql', () => {
    const redis = { ...query, attributes: { 'db.system.name': 'redis' } };
    expect(analyzeCreateTaskTrace([post, create, redis], TRACE).hasSql).toBe(false);
  });

  it('ignores spans of another trace, even with the complete chain', () => {
    const foreign = [post, create, query].map((item) => ({ ...item, traceId: OTHER_TRACE }));
    expect(analyzeCreateTaskTrace(foreign, TRACE)).toEqual({ hasHttp: false, hasDomain: false, hasSql: false, chainOk: false });
  });

  it('ends without closing the chain when the parents form a cycle', () => {
    const loopA = span({ spanId: '20', parentSpanId: '21', name: 'task.create' });
    const loopB = span({ spanId: '21', parentSpanId: '20' });
    expect(analyzeCreateTaskTrace([post, loopA, loopB, { ...query, parentSpanId: '20' }], TRACE).chainOk).toBe(false);
  });

  it('lists everything that is missing when the trace is empty', () => {
    expect(missingInTrace(analyzeCreateTaskTrace([], TRACE))).toEqual([
      'the HTTP server span of the create-task POST',
      'the task.create span',
      'a Postgres query span',
      'the HTTP > task.create > SQL chain (parent and child)',
    ]);
  });

  it('lists nothing when the trace is complete', () => {
    expect(missingInTrace(analyzeCreateTaskTrace([post, create, query], TRACE))).toEqual([]);
  });
});
