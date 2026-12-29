import { createCoreFixture, endSession, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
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
  fx = await createCoreFixture(testDb.db, 'Undo spans workspace');
});

const IMPORTED_TITLE = 'Confidential task Andromeda';
const ORIGINAL_TITLE = 'Confidential task Orion';
const AGENT_TITLE = 'Confidential task Cassiopeia';
const DOC_TITLE = 'Confidential doc Lira';

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

function spansNamed(name: string): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => span.name === name);
}

describe('spans of the session undo', () => {
  it('the preview and the application carry the undone session\'s id and the counters per effect, without title nor field value; the repetition too', async () => {
    const { response: existing } = await core.createTask(fx.ctx, { listId: fx.listId, title: ORIGINAL_TITLE }, randomUUID());
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.createTask(grant.ctx, { listId: fx.listId, title: IMPORTED_TITLE }, randomUUID());
    await core.updateTask(grant.ctx, { taskId: existing.id, expectedRevision: 1, changes: { title: AGENT_TITLE } }, randomUUID());
    await core.createAgentDoc(grant.ctx, { title: DOC_TITLE, location: { kind: 'space', id: fx.spaceId }, contentMd: DOC_TITLE }, randomUUID());
    await endSession(core, fx.ctx, grant.sessionId);
    exporter.reset();

    await core.previewUndoAgentSession({ ...fx.ctx, sessionId: 'from-screen' }, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, 'span-undo');
    await core.undoAgentSession(fx.ctx, grant.sessionId, 'span-undo');
    await core.undoAgentSession(fx.ctx, grant.sessionId, 'span-undo-new-again');

    const counts = (archive: number, restore: number, docArchive: number) => ({
      'undo.archive_count': archive,
      'undo.restore_count': restore,
      'undo.preserve_count': 0,
      'undo.conflict_count': 0,
      'undo.comment_delete_count': 0,
      'undo.container_archive_count': 0,
      'undo.container_preserve_count': 0,
      'undo.doc_archive_count': docArchive,
      'undo.doc_preserve_count': 0,
    });
    const convention = { workspace_id: fx.workspaceId, session_id: grant.sessionId, feature: 'agents' };
    expect(spansNamed('session.undo_preview').map((span) => span.attributes)).toEqual([{ ...convention, ...counts(1, 1, 1) }]);
    expect(spansNamed('session.undo').map((span) => span.attributes)).toEqual([
      { ...convention, ...counts(1, 1, 1) },
      { ...convention, ...counts(1, 1, 1) },
      { ...convention, ...counts(0, 0, 0) },
    ]);
    for (const span of exporter.getFinishedSpans()) {
      for (const secret of [IMPORTED_TITLE, ORIGINAL_TITLE, AGENT_TITLE, DOC_TITLE]) expect(exported(span)).not.toContain(secret);
    }
  });

  it('a refused application marks the span with the error type, without counters, and an invalid id does not become session_id', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    exporter.reset();

    await expect(core.undoAgentSession(grant.ctx, grant.sessionId, 'from-the-agent')).rejects.toBeInstanceOf(DomainFailure);
    await expect(core.previewUndoAgentSession(fx.ctx, 'not-a-uuid')).rejects.toBeInstanceOf(DomainFailure);

    expect(spansNamed('session.undo').map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: grant.sessionId, feature: 'agents', 'error.type': 'DomainFailure' },
    ]);
    expect(spansNamed('session.undo_preview').map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'none', feature: 'agents', 'error.type': 'DomainFailure' },
    ]);
  });
});
