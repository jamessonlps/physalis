import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the favorites');
  exporter.reset();
});

const FAVORITE_SPANS = ['favorite.list', 'favorite.set', 'favorite.unset'];
const favoriteSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => FAVORITE_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:favorite-spans] favorites spans', () => {
  it('[core:favorite-spans] each operation emits the convention span with workspace_id, session_id and feature, without title nor target id', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Confidential Zephyrus' });
    exporter.reset();

    await core.setFavorite(fx.ctx, { kind: 'task', id: target.id }, 'span-1');
    await core.listFavorites(fx.ctx);
    await core.unsetFavorite(fx.ctx, { kind: 'task', id: target.id }, 'span-2');

    const spans = favoriteSpans();
    expect(spans.map((span) => span.name)).toEqual(['favorite.set', 'favorite.list', 'favorite.unset']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'favorites' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of ['Zephyrus', 'confidential', target.id, target.ref]) expect(exported(span)).not.toContain(content);
    }
  });
});
