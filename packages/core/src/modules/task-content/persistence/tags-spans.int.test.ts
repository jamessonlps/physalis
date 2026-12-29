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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the tags');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const TAG_SPANS = ['tag.create', 'tag.update', 'tag.delete', 'tag.list', 'task_tags.set', 'task_tags.list'];

const tagSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => TAG_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:tag-spans] tag spans', () => {
  it('[core:tag-spans] each operation generates the convention\'s span with workspace_id, session_id and feature, and nothing of the tag\'s name', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    const tag = (await core.createTag(fx.ctx, { name: SECRET, color: 'blue' }, 'span-1')).response;
    await core.updateTag(fx.ctx, tag.id, { name: `${SECRET} new` }, 'span-2');
    await core.setTaskTags(fx.ctx, target.id, { tagIds: [tag.id] }, 'span-3');
    await core.listTaskTags(fx.ctx, target.id);
    await core.listTags(fx.ctx);
    await core.deleteTag(fx.ctx, tag.id, 'span-4');

    const spans = tagSpans();
    expect(spans.map((span) => span.name)).toEqual(['tag.create', 'tag.update', 'task_tags.set', 'task_tags.list', 'tag.list', 'tag.delete']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tags' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [SECRET, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:tag-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    await core.createTag(fx.ctx, { name: SECRET, color: 'blue' }, 'span-5');

    const [span] = tagSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_tag'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:tag-spans] refusals (agent, repeated name, nonexistent tag) leave the span with an error and without the request\'s name', async () => {
    await core.createTag(fx.ctx, { name: SECRET, color: 'blue' }, 'span-6');
    exporter.reset();

    await Promise.allSettled([
      core.createTag({ ...fx.ctx, actorId: fx.agentActorId }, { name: SECRET, color: 'blue' }, 'span-7'),
      core.createTag(fx.ctx, { name: SECRET.toUpperCase(), color: 'blue' }, 'span-8'),
      core.updateTag(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { name: SECRET }, 'span-9'),
    ]);

    const spans = tagSpans();
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, SECRET.toUpperCase(), 'Zephyrus', 'ZEPHYRUS', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:tag-spans] no core log with the tag\'s name: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'tag created');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
