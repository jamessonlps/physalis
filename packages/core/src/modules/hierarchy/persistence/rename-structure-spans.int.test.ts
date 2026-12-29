import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createFolder, createList, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
let folderId: string;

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans for renaming');
  folderId = (await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder vintage reserved' })).id;
  exporter.reset();
});

const OLD_NAME = 'Folder vintage reserved';
const NEW_NAME = 'Name confidential Zephyrus';
const RENAME_SPANS = ['space.rename', 'folder.rename', 'list.rename'];

function renameSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => RENAME_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:rename-structure] spans of the rename writes', () => {
  it('[core:rename-structure] each write emits the convention span with workspace, session and feature, without the old nor the new name', async () => {
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId, name: 'List vintage reserved' });

    await core.renameSpace(fx.ctx, fx.spaceId, { name: NEW_NAME }, 'span-1');
    await core.renameFolder(fx.ctx, folderId, { name: NEW_NAME }, 'span-2');
    await core.renameList(fx.ctx, list.id, { name: NEW_NAME }, 'span-3');

    const spans = renameSpans();
    expect(spans.map((span) => span.name)).toEqual(['space.rename', 'folder.rename', 'list.rename']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'structure' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [NEW_NAME, OLD_NAME, 'Zephyrus', 'confidential', 'vintage', 'reserved']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:rename-structure] the activity stores the span\'s trace_id when the context does not bring one', async () => {
    await core.renameFolder(fx.ctx, folderId, { name: NEW_NAME }, 'span-4');

    const [span] = renameSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'rename_folder'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:rename-structure] the agent\'s refusal and the node that does not exist leave the span with error and without the request\'s name', async () => {
    const attempts = [
      core.renameSpace({ ...fx.ctx, actorId: fx.agentActorId }, fx.spaceId, { name: NEW_NAME }, 'span-5'),
      core.renameSpace(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { name: NEW_NAME }, 'span-6'),
    ];
    await Promise.allSettled(attempts);

    const spans = renameSpans();
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [NEW_NAME, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });
});
