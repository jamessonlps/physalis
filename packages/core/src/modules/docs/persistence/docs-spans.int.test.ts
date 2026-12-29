import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createFolder, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the docs spans');
  exporter.reset();
});

const TITLE = 'Confidential title Zephyrus';
const TEXT = 'confidential Text Quetzal';
const NEW_TITLE = 'Brand new title confidential Aurora';
const DOC_SPANS = ['doc.create', 'doc.read', 'doc.list', 'doc.rename'];

function docSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => DOC_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:doc-spans] spans of the doc operations', () => {
  it('[core:doc-spans] creating, reading, listing and renaming generate the convention span with workspace, session and feature, with no title, text or ref', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });

    const { response } = await core.createDoc(fx.ctx, { title: TITLE, location: { kind: 'space', id: fx.spaceId }, contentMd: TEXT }, 'span-1');
    await core.getDoc(fx.ctx, response.ref);
    await core.listDocs(fx.ctx, { folderId: folder.id });
    await core.renameDoc(fx.ctx, response.id, { title: NEW_TITLE }, 'span-2');

    const spans = docSpans();
    expect(spans.map((span) => span.name)).toEqual(['doc.create', 'doc.read', 'doc.list', 'doc.rename']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'docs' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [TITLE, NEW_TITLE, TEXT, 'Zephyrus', 'Quetzal', 'Aurora', response.ref, 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:doc-spans] the activity stores the span trace_id when the context does not bring one', async () => {
    await core.createDoc(fx.ctx, { title: TITLE, location: { kind: 'space', id: fx.spaceId } }, 'span-3');

    const [span] = docSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_doc'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:doc-spans] the agent refusal, the nonexistent doc and the invalid request leave the span with an error and without the request content', async () => {
    const attempts = [
      core.createDoc({ ...fx.ctx, actorId: fx.agentActorId }, { title: TITLE, location: { kind: 'space', id: fx.spaceId }, contentMd: TEXT }, 'span-4'),
      core.getDoc(fx.ctx, 'DOC-99'),
      core.renameDoc(fx.ctx, 'DOC-99', { title: NEW_TITLE }, 'span-5'),
      core.createDoc(fx.ctx, { title: TITLE, location: { kind: 'space', id: fx.spaceId }, contentMd: 'a\u0000b' }, 'span-6'),
    ];
    await Promise.allSettled(attempts);

    const spans = docSpans();
    expect(spans).toHaveLength(4);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [TITLE, NEW_TITLE, TEXT, 'Zephyrus', 'Quetzal', 'Aurora', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });
});
