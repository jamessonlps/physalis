import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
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
  fx = await createCoreFixture(testDb.db, 'Move spans workspace');
});

const MOVE_SPANS = ['space.reorder', 'folder.move', 'list.move', 'doc.move'];
const SECRETS = ['Space Zephyrus', 'Folder Zephyrus', 'List Zephyrus', 'Doc Zephyrus', 'Zephyrus'];
const key = () => randomUUID();

function moveSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => MOVE_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:move-structure-spans] spans of the moves', () => {
  it('[core:move-structure-spans] each move emits its own span with workspace, session and feature, without any name', async () => {
    const other = (await core.createSpace(fx.ctx, { name: 'Space Zephyrus' }, key())).response.id;
    const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder Zephyrus' }, key())).response.id;
    const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List Zephyrus' }, key())).response.id;
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc Zephyrus', location: { kind: 'space', id: fx.spaceId } }, key())).response;
    exporter.reset();

    await core.reorderSpace(fx.ctx, other, { beforeSpaceId: null, afterSpaceId: fx.spaceId }, key());
    await core.moveFolder(fx.ctx, folder, { spaceId: other, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());
    await core.moveList(fx.ctx, list, { spaceId: fx.spaceId, folderId: null, beforeListId: null, afterListId: null }, key());
    await core.moveDoc(fx.ctx, doc.ref, { location: { kind: 'folder', id: folder }, beforeDocId: null, afterDocId: null }, key());

    const spans = moveSpans();
    expect(spans.map((span) => span.name)).toEqual(MOVE_SPANS);
    expect(spans.map((span) => span.attributes['feature'])).toEqual(['structure', 'structure', 'structure', 'docs']);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: 'none' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const secret of SECRETS) expect(exported(span)).not.toContain(secret);
    }
  });

  it('[core:move-structure-spans] a refusal leaves the span with error and without any name', async () => {
    const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List Zephyrus' }, key())).response.id;
    exporter.reset();
    await Promise.allSettled([
      core.moveList({ ...fx.ctx, actorId: fx.agentActorId }, list, { spaceId: fx.spaceId, folderId: null, beforeListId: null, afterListId: null }, key()),
      core.moveFolder(fx.ctx, randomUUID(), { spaceId: fx.spaceId, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key()),
    ]);
    const spans = moveSpans();
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      for (const secret of SECRETS) expect(exported(span)).not.toContain(secret);
    }
  });
});
