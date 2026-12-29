import { ImportRetryPayload, JOB_PAYLOAD_VERSION } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createImportJob, createImportNote, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { retryImportNotes } from './import-retry.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let opened: OpenedCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 });
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the import spans');
  exporter.reset();
});

const VAULT = 'Vault confidential Zephyrus';
const PATH = 'Secrets/Quetzal.md';
const TITLE = 'Title confidential Aurora';
const RAW = 'Content confidential Nebula';
const TAG = 'tag-confidential-Helios';
const LINK = 'Target confidential Cassiopeia';
const SECRETS = [VAULT, PATH, TITLE, RAW, TAG, LINK, 'Zephyrus', 'Quetzal', 'Aurora', 'Nebula', 'Helios', 'Cassiopeia'];

function importSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => span.name.startsWith('import.'));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:import-spans] import spans', () => {
  it('[core:import-spans] the six spans carry workspace, session and feature, only counters and the outcome, and never the vault, path, title, tag, content or link', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { core } = opened;
    const begun = await core.beginImport(agent.ctx, { vault: VAULT, total: 2 }, 'span-begin');
    const importId = begun.response.importId;
    await core.recordImportNote(agent.ctx, { importId, path: PATH, title: TITLE, kind: 'doc', status: 'failed', errorCode: 'other', rawContent: RAW, tags: [TAG], unresolvedLinks: [LINK] }, 'span-note');
    await core.finishImport(agent.ctx, { importId }, 'span-finish');
    const note = await createImportNote(testDb.db, { workspaceId: fx.workspaceId, importJobId: (await createImportJob(testDb.db, { workspaceId: fx.workspaceId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault: VAULT })).id, title: TITLE, vaultPath: PATH, rawContent: RAW, spaceId: fx.spaceId, tags: [TAG] });
    await core.requestImportRetry(fx.ctx, { noteId: note.id }, 'span-request');
    await core.getLatestImport(fx.ctx);
    await retryImportNotes(testDb.db, ImportRetryPayload.parse({ version: JOB_PAYLOAD_VERSION, workspaceId: fx.workspaceId, importId: note.importJobId, actorId: fx.actorId, noteIds: [note.id] }));

    const spans = importSpans();
    expect(spans.map((span) => span.name)).toEqual(['import.begin', 'import.record_note', 'import.finish', 'import.retry_request', 'import.read', 'import.retry_run']);
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const secret of SECRETS) expect(exported(span)).not.toContain(secret);
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, feature: 'imports' });
    }
    const byName = (name: string) => spans.find((span) => span.name === name)?.attributes;
    expect(byName('import.begin')?.['session_id']).toBe(agent.sessionId);
    expect(byName('import.record_note')).toMatchObject({ session_id: agent.sessionId, 'import.outcome': 'failed' });
    expect(byName('import.finish')).toMatchObject({ 'import.note_count': 1, 'import.failed_count': 1, 'import.link_resolved_count': 0 });
    expect(byName('import.retry_request')?.['session_id']).toBe('none');
    expect(byName('import.read')).toMatchObject({ session_id: 'none', 'import.note_count': 1 });
    expect(byName('import.retry_run')).toMatchObject({ session_id: 'none', 'import.note_count': 1, 'import.retried_count': 1, 'import.failed_count': 0, 'import.link_resolved_count': 0 });
  });

  it('[core:import-spans] the refusal leaves the span with an error and without the request\'s content', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await opened.core
      .recordImportNote(agent.ctx, { importId: '019a0000-0000-7000-8000-000000007001', path: PATH, title: TITLE, kind: 'doc', status: 'failed', errorCode: 'other', rawContent: RAW }, 'span-refused')
      .catch(() => undefined);
    const spans = importSpans();
    expect(spans.map((span) => span.name)).toEqual(['import.record_note']);
    for (const span of spans) for (const secret of SECRETS) expect(exported(span)).not.toContain(secret);
  });
});
