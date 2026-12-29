import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the comments');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus of the comment';
const COMMENT_SPANS = ['comment.list', 'comment.create', 'comment.edit', 'comment.delete'];

const commentSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => COMMENT_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:comment-spans] comment spans', () => {
  it('[core:comment-spans] each operation generates the convention\'s span with workspace_id, session_id and feature, with no text and no comment id', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    const created = (await core.addComment(fx.ctx, target.id, { bodyMd: SECRET }, 'span-1')).response;
    await core.editComment(fx.ctx, target.id, created.id, { bodyMd: `${SECRET} edited` }, 'span-2');
    await core.listComments(fx.ctx, target.id, {});
    await core.deleteComment(fx.ctx, target.id, created.id, 'span-3');

    const spans = commentSpans();
    expect(spans.map((span) => span.name)).toEqual(['comment.create', 'comment.edit', 'comment.list', 'comment.delete']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'comments' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [SECRET, 'Zephyrus', 'confidential', created.id]) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:comment-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    await core.addComment(fx.ctx, target.id, { bodyMd: SECRET }, 'span-4');

    const [span] = commentSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'add_comment'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:comment-spans] refusals (agent, nonexistent task, nonexistent comment) leave the span with an error and without the request\'s text', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    await Promise.allSettled([
      core.addComment({ ...fx.ctx, actorId: fx.agentActorId }, target.id, { bodyMd: SECRET }, 'span-5'),
      core.addComment(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { bodyMd: SECRET }, 'span-6'),
      core.editComment(fx.ctx, target.id, '019a0000-0000-7000-8000-00000000beef', { bodyMd: SECRET }, 'span-7'),
    ]);

    const spans = commentSpans();
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });
});
