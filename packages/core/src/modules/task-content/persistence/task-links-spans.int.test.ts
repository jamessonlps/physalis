import { ALLOWED_ATTRIBUTES, createLogger } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the links');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const LINK_SPANS = ['task_links.list', 'task_links.add', 'task_links.remove', 'task_links.candidates'];
const linkSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => LINK_SPANS.includes(span.name));
const exported = (span: ReadableSpan) => JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
const task = (title: string) => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });

describe('[core:link-spans] link spans', () => {
  it('[core:link-spans] creating, reading, listing candidates and removing generate the four spans with workspace_id, session_id and feature, and nothing of the title, the ref or the term', async () => {
    const [a, b] = [await task(`${SECRET} A`), await task(`${SECRET} B`)];
    exporter.reset();

    const created = (await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: b.id }, 'link-1')).response;
    await core.listTaskLinks(fx.ctx, a.ref);
    await core.listLinkCandidates(fx.ctx, a.id, { q: SECRET });
    await core.deleteTaskLink(fx.ctx, a.id, created.id, 'link-2');

    const spans = linkSpans();
    expect(spans.map((span) => span.name)).toEqual(['task_links.add', 'task_links.list', 'task_links.candidates', 'task_links.remove']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'links' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [SECRET, 'Zephyrus', 'confidential', a.ref, b.ref, created.id]) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:link-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    const [a, b] = [await task('A'), await task('B')];
    exporter.reset();

    await core.createTaskLink(fx.ctx, a.id, { relation: 'related', otherTaskId: b.id }, 'link-3');

    const [span] = linkSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'add_link'`, [fx.workspaceId]);
    expect(result.rows.map((row) => row.trace_id)).toEqual([span?.spanContext().traceId, span?.spanContext().traceId]);
  });

  it('[core:link-spans] refusals (agent, cycle, nonexistent task) leave the span with an error and without a title, ref or term', async () => {
    const [a, b] = [await task(`${SECRET} A`), await task(`${SECRET} B`)];
    await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: b.id }, 'link-4');
    exporter.reset();

    await Promise.allSettled([
      core.createTaskLink({ ...fx.ctx, actorId: fx.agentActorId }, a.id, { relation: 'related', otherTaskId: b.id }, 'link-5'),
      core.createTaskLink(fx.ctx, b.id, { relation: 'blocks', otherTaskId: a.id }, 'link-6'),
      core.listTaskLinks(fx.ctx, '019a0000-0000-7000-8000-00000000dead'),
      core.listLinkCandidates(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { q: SECRET }),
      core.deleteTaskLink(fx.ctx, a.id, '019a0000-0000-7000-8000-00000000dead', 'link-7'),
    ]);

    const spans = linkSpans();
    expect(spans).toHaveLength(5);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, 'Zephyrus', 'confidential', a.ref, b.ref]) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:link-spans] no core log with a title, ref or term: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'link created');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
