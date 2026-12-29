import { ViewOptions } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the views');
  exporter.reset();
});

const VIEW_SPANS = ['view.list', 'view.create', 'view.update', 'view.delete', 'view.save_origin'];
const viewSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => VIEW_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:view-spans] spans of the views', () => {
  it('[core:view-spans] each operation emits the convention span with workspace_id, session_id and feature, without name, options nor tag or field ids', async () => {
    const tagId = (await core.createTag(fx.ctx, { name: 'Tag secret', color: 'red' }, 'e-1')).response.id;
    const fieldId = (await core.createField(fx.ctx, { name: 'Field secret', type: 'dropdown', options: [{ label: 'High', color: 'red' }], listIds: [fx.listId] }, 'c-1')).response.id;
    const options = ViewOptions.parse({
      version: 1,
      sort: 'manual',
      groupBy: `field:${fieldId}`,
      columns: ['priority'],
      priorities: [],
      types: [],
      showClosed: true,
      tagIds: [tagId],
      cardFieldIds: [fieldId],
      query: 'confidential query',
      filter: null,
    });
    exporter.reset();

    const created = (await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'View Zephyrus', options }, 'span-1')).response;
    await core.listViews(fx.ctx, fx.listId);
    await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'Zephyrus 2' }, 'span-2');
    await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options }, 'span-3');
    await core.deleteView(fx.ctx, fx.listId, created.id, 'span-4');

    const spans = viewSpans();
    expect(spans.map((span) => span.name)).toEqual(['view.create', 'view.list', 'view.update', 'view.save_origin', 'view.delete']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'views' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of ['Zephyrus', 'confidential', 'query', tagId, fieldId, created.id, fx.listId]) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:view-spans] a refusal also comes out without name, options nor ids, and the error message carries only paths', async () => {
    const ghost = '019a0000-0000-7000-8000-00000000dead';
    const options = ViewOptions.parse({
      version: 1,
      sort: 'manual',
      groupBy: 'status',
      columns: [],
      priorities: [],
      types: [],
      showClosed: true,
      tagIds: [ghost],
      cardFieldIds: [],
      query: 'private search',
      filter: null,
    });

    const failure = await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Name private', options }, 'span-5').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DomainFailure);
    expect(failure instanceof Error ? failure.message : '').not.toMatch(/private|dead/);
    const spans = viewSpans();
    expect(spans.map((span) => span.name)).toEqual(['view.create']);
    for (const span of spans) for (const content of ['private', 'privately', ghost]) expect(exported(span)).not.toContain(content);
  });
});
