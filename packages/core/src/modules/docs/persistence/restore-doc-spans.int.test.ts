import { DocLocation } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, endSession, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the restore doc spans');
  exporter.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const TITLE = 'Confidential title Zephyrus';
const TEXT = 'confidential Text Quetzal';
const QUERY = 'confidential search Aurora';
const RESTORE_SPANS = ['doc.restore', 'doc.list_archived'];

const restoreSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => RESTORE_SPANS.includes(span.name));

const exported = (span: ReadableSpan): string => JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });

async function archivedDoc() {
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const created = (
    await core.createAgentDoc(grant.ctx, { title: TITLE, location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: TEXT }, randomUUID())
  ).response;
  await endSession(core, fx.ctx, grant.sessionId);
  await core.undoAgentSession(fx.ctx, grant.sessionId, randomUUID());
  return created;
}

describe('[core:restore-doc-spans-no-content] spans of restoring and listing archived docs', () => {
  it('[core:restore-doc-spans-no-content] restoring and listing generate the convention span with workspace, session and feature, with no title, text, ref or search', async () => {
    const doc = await archivedDoc();
    exporter.reset();
    const output: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    });

    await core.listArchivedDocs(fx.ctx, { q: QUERY });
    await core.listArchivedDocs(fx.ctx, { q: doc.ref });
    await core.restoreDoc(fx.ctx, doc.ref, randomUUID());

    const spans = restoreSpans();
    expect(spans.map((span) => span.name)).toEqual(['doc.list_archived', 'doc.list_archived', 'doc.restore']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'docs' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const content of [TITLE, TEXT, QUERY, doc.ref, 'Zephyrus', 'Quetzal', 'Aurora', 'confidential']) expect(exported(span)).not.toContain(content);
    }
    for (const content of [TITLE, TEXT, QUERY, doc.ref, 'Zephyrus', 'Quetzal', 'Aurora', 'confidential']) expect(output.join('')).not.toContain(content);
  });

  it('[core:restore-doc-spans-no-content] the agent refusal, of the active doc and of the nonexistent one, leaves the span with an error and without the request content', async () => {
    const active = (await core.createDoc(fx.ctx, { title: TITLE, location: DocLocation.parse({ kind: 'space', id: fx.spaceId }), contentMd: TEXT }, randomUUID())).response;
    exporter.reset();

    await Promise.allSettled([
      core.restoreDoc({ ...fx.ctx, actorId: fx.agentActorId }, active.ref, randomUUID()),
      core.restoreDoc(fx.ctx, active.ref, randomUUID()),
      core.restoreDoc(fx.ctx, 'DOC-99', randomUUID()),
      core.listArchivedDocs(fx.ctx, { q: `a\u0000${QUERY}` }),
    ]);

    const spans = restoreSpans();
    expect(spans).toHaveLength(4);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [TITLE, TEXT, QUERY, active.ref, 'Zephyrus', 'Quetzal', 'Aurora', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });
});
