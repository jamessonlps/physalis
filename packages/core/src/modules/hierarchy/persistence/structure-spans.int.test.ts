import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, structureActivity, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: Core;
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
  fx = await createCoreFixture(testDb.db, 'Structure workspace');
  exporter.reset();
});

const NAME = 'Name confidential Zephyrus';
const STRUCTURE_SPANS = ['space.create', 'folder.create', 'list.create'];

function structureSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => STRUCTURE_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:structure-spans] spans of the structure writes', () => {
  it('[core:structure-spans] each write emits the convention span, with workspace, session and feature, without the name of the space, folder or list', async () => {
    const ctx = { ...fx.ctx, sessionId: 'session-42' };
    const space = await core.createSpace(ctx, { name: NAME }, 'span-1');
    const folder = await core.createFolder(fx.ctx, { spaceId: space.response.id, name: NAME }, 'span-2');
    await core.createList(ctx, { spaceId: space.response.id, folderId: folder.response.id, name: NAME }, 'span-3');

    const spans = structureSpans();
    expect(spans.map((span) => span.name)).toEqual(['space.create', 'folder.create', 'list.create']);
    expect(spans.map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'session-42', feature: 'structure' },
      { workspace_id: fx.workspaceId, session_id: 'none', feature: 'structure' },
      { workspace_id: fx.workspaceId, session_id: 'session-42', feature: 'structure' },
    ]);
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [NAME, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:structure-spans] the activity stores the span\'s trace_id when the context does not bring one', async () => {
    await core.createSpace(fx.ctx, { name: NAME }, 'span-4');

    const [span] = structureSpans();
    const [entry] = await structureActivity(testDb.db, fx.workspaceId);
    expect(span?.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(entry?.traceId).toBe(span?.spanContext().traceId);
  });

  it('[core:structure-spans] failure spans mark the error type, without the name nor SQL', async () => {
    const results = await Promise.allSettled([
      core.createSpace(fx.ctx, { name: ' ' }, 'span-5'),
      core.createFolder(fx.ctx, { spaceId: '019a0000-0000-7000-8000-00000000dead', name: NAME }, 'span-6'),
    ]);

    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    const failed = structureSpans().filter((span) => span.status.code === SpanStatusCode.ERROR);
    expect(failed.map((span) => [span.name, span.attributes['error.type']]).sort()).toEqual([
      ['folder.create', 'DomainFailure'],
      ['space.create', 'DomainFailure'],
    ]);
    for (const span of structureSpans()) {
      expect(exported(span)).not.toContain('Zephyrus');
      expect(exported(span)).not.toMatch(/insert into|select /i);
    }
  });
});
