import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { JOB_PAYLOAD_VERSION, WorkspaceId, collabDocumentName } from '@physalis/contracts';
import { DOC_OPS, openCollabStore, openCore, openQueueRuntime, type CollabDocKey, type CollabStore, type OpenedCore, type QueueRuntime } from '@physalis/core';
import {
  createCoreFixture,
  grantAgentSession,
  openPersonSession,
  openTestDb,
  waitFor,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { createDocOpsHandler } from './operations.ts';
import { appendValue, projectDocument } from './projections.ts';
import { createCollabServer, type CollabServer } from './server.ts';

let testDb: TestDb;
let opened: OpenedCore;
let fx: CoreFixture;
let agent: AgentGrant;
const cleanups: (() => Promise<void> | void)[] = [];

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the collab');
  agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function newDoc(contentMd = 'Start of the doc.'): Promise<CollabDocKey & { ref: string }> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id, ref: response.ref };
}

function append(doc: CollabDocKey, contentMd: string, key = `append-${randomUUID()}`) {
  return opened.core.appendToDoc(agent.ctx, doc.docItemId, { contentMd }, key);
}

const PersistedRow = z.object({ state: z.instanceof(Buffer).nullable(), revision: z.int(), updatedAt: z.date() });
const OperationRow = z.object({ appliedAt: z.date().nullable(), errorCode: z.string().nullable() });

async function persisted(doc: CollabDocKey) {
  const result = await testDb.pool.query(
    'select d.ydoc as "state", i.revision, i.updated_at as "updatedAt" from items i join docs d on d.workspace_id = i.workspace_id and d.item_id = i.id where i.id = $1',
    [doc.docItemId],
  );
  const row = PersistedRow.parse(result.rows[0]);
  const ydoc = new Y.Doc();
  try {
    if (row.state !== null) Y.applyUpdate(ydoc, row.state);
    return { ...row, markdown: projectDocument(ydoc).markdown };
  } finally {
    ydoc.destroy();
  }
}

async function operationRow(id: string) {
  const result = await testDb.pool.query('select applied_at as "appliedAt", error_code as "errorCode" from doc_operations where id = $1', [id]);
  return OperationRow.parse(result.rows[0]);
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

async function startInProcess(): Promise<{ server: CollabServer; store: CollabStore; runtime: QueueRuntime; handler: ReturnType<typeof createDocOpsHandler>; port: number }> {
  const log = memoryLog();
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => runtime.health(), log });
  const handler = createDocOpsHandler({ store, server, log });
  const runtime = openQueueRuntime(testDb.connectionString, { queues: [DOC_OPS], handlers: [handler], pollingIntervalSeconds: 0.5, log });
  await runtime.start();
  await server.republishStale();
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await runtime.stop({ timeoutMs: 2000 });
    await server.close(2000);
    await store.close();
  });
  return { server, store, runtime, handler, port };
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

async function spawnCollab(port: number, debounceMs: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [MAIN], {
    env: {
      PATH: process.env['PATH'],
      DATABASE_URL: testDb.connectionString,
      ALLOWED_ORIGINS: ORIGIN,
      COLLAB_PORT: String(port),
      COLLAB_HOST: '127.0.0.1',
      COLLAB_DEBOUNCE_MS: String(debounceMs),
    },
    stdio: 'ignore',
  });
  cleanups.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  await waitFor(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${String(port)}/health`)).status === 200;
      } catch {
        return false;
      }
    },
    { timeoutMs: 30_000, description: 'the collab server starts' },
  );
  return child;
}

function crash(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    child.once('exit', () => {
      resolve();
    });
    child.kill('SIGKILL');
  });
}

describe('[collab:crash-no-loss] the collab crashes without shutting down, and nothing confirmed is lost', () => {
  it('[collab:crash-no-loss] after the ack of an operation, the text stays in the binary and the projection is rebuilt on the next startup', async () => {
    const doc = await newDoc();
    const port = await freePort();
    const first = await spawnCollab(port, 2000);
    const { response } = await append(doc, 'Confirmed text.');
    await waitFor(async () => (await operationRow(response.operationId)).appliedAt instanceof Date, { timeoutMs: 30_000, description: 'the operation is applied' });

    await crash(first);

    expect((await persisted(doc)).markdown).toContain('Confirmed text.');
    await spawnCollab(port, 2000);
    await waitFor(async () => (await opened.core.getDoc(fx.ctx, doc.docItemId)).contentMd.includes('Confirmed text.'), {
      timeoutMs: 30_000,
      description: 'the projection shows the text',
    });
    expect(occurrences((await persisted(doc)).markdown, 'Confirmed text.')).toBe(1);
  }, 90_000);

  it('[collab:crash-no-loss] an operation left pending while the collab was down is applied once by the new server', async () => {
    const doc = await newDoc();
    const { response } = await append(doc, 'Pending during the crash.');
    expect((await opened.core.getDoc(fx.ctx, doc.docItemId)).agentEditors.map((editor) => editor.actorId)).toEqual([fx.agentActorId]);

    await spawnCollab(await freePort(), 2000);

    await waitFor(async () => (await operationRow(response.operationId)).appliedAt instanceof Date, { timeoutMs: 30_000, description: 'the operation is applied' });
    expect(occurrences((await persisted(doc)).markdown, 'Pending during the crash.')).toBe(1);
    expect(await operationRow(response.operationId)).toMatchObject({ errorCode: null });
  }, 90_000);

  it('[collab:crash-no-loss] an edit from a tab that the collab did not get to write comes back when the tab reconnects to the new server', async () => {
    const doc = await newDoc('Beginning.');
    const port = await freePort();
    const first = await spawnCollab(port, 60_000);
    const { token } = await openPersonSession(testDb.db, fx.ctx);
    const tab: Tab = openTab({ port, doc, token });
    cleanups.push(() => {
      tab.destroy();
    });
    await tab.synced;
    appendValue(tab.document, [{ type: 'p', children: [{ text: 'Typed before the crash.' }] }]);
    await waitFor(() => !tab.provider.hasUnsyncedChanges, { timeoutMs: 10_000, description: 'the server receives the edit' });

    await crash(first);
    expect((await persisted(doc)).markdown).not.toContain('Typed before the crash.');

    await spawnCollab(port, 100);
    await waitFor(async () => (await persisted(doc)).markdown.includes('Typed before the crash.'), { timeoutMs: 30_000, description: 'the tab sends the edit back' });
    expect(occurrences((await persisted(doc)).markdown, 'Typed before the crash.')).toBe(1);
  }, 90_000);
});

describe('[collab:idempotent-append] the append does not repeat', () => {
  it('[collab:idempotent-append] the same key twice gives one operation and the text once; the job delivered again after being applied does not repeat it', async () => {
    const doc = await newDoc();
    const { handler } = await startInProcess();
    const key = `append-${randomUUID()}`;

    const [one, two] = await Promise.all([append(doc, 'Just once.', key), append(doc, 'Just once.', key)]);
    expect(one.response).toEqual(two.response);
    await waitFor(async () => (await operationRow(one.response.operationId)).appliedAt instanceof Date, { timeoutMs: 30_000, description: 'the operation is applied' });
    const after = await persisted(doc);
    expect(occurrences(after.markdown, 'Just once.')).toBe(1);

    const payload = { version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: one.response.operationId };
    const ctx = { jobId: randomUUID(), queue: 'doc-ops', attempt: 2, lastAttempt: false, signal: new AbortController().signal, log: memoryLog() };
    expect(await handler.execute(payload, ctx)).toBe('done');

    const again = await persisted(doc);
    expect(occurrences(again.markdown, 'Just once.')).toBe(1);
    expect(again.revision).toBe(after.revision);
    const operations = await testDb.pool.query('select count(*)::int as total from doc_operations where doc_item_id = $1', [doc.docItemId]);
    expect(operations.rows).toEqual([{ total: 1 }]);
  }, 60_000);
});

describe('[collab:append-to-archived-doc] operation on an archived doc', () => {
  it('[collab:append-to-archived-doc] the pending operation of an archived doc fails with doc_not_found and the doc is not reopened', async () => {
    const doc = await newDoc();
    const { response } = await append(doc, 'For a doc that is going to be archived.');
    await testDb.pool.query('update items set archived_at = now() where id = $1', [doc.docItemId]);

    const { server } = await startInProcess();

    await waitFor(async () => (await operationRow(response.operationId)).errorCode === 'doc_not_found', { timeoutMs: 30_000, description: 'the operation fails' });
    expect(await operationRow(response.operationId)).toMatchObject({ appliedAt: null });
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect((await persisted(doc)).state).toBeNull();
  }, 60_000);
});

describe('[collab:materialize-no-revision] a doc created by the core opens in the collab', () => {
  it('[collab:materialize-no-revision] the binary is born from the projection, with the text, without raising the revision; the tab opens with the text', async () => {
    const doc = await newDoc('# Created by the core\n\nWith TASK-3 in the text.');
    const before = await persisted(doc);
    expect(before.state).toBeNull();
    const { server, port } = await startInProcess();

    await server.keep(doc);

    const after = await persisted(doc);
    expect(after.state).not.toBeNull();
    expect(after.markdown).toBe('# Created by the core\n\nWith TASK-3 in the text.\n');
    expect(after.revision).toBe(1);
    expect(after.updatedAt).toEqual(before.updatedAt);
    const loaded = server.hocuspocus.documents.get(collabDocumentName(doc.workspaceId, doc.docItemId));
    expect(loaded && projectDocument(loaded).markdown).toBe(after.markdown);

    const { token } = await openPersonSession(testDb.db, fx.ctx);
    const tab = openTab({ port, doc, token });
    cleanups.push(() => {
      tab.destroy();
    });
    await tab.synced;
    expect(projectDocument(tab.document).markdown).toBe(after.markdown);
    expect((await persisted(doc)).revision).toBe(1);
  }, 60_000);
});

describe('[collab:edit-doc] edit_doc operations against real Postgres and queue', () => {
  it('[collab:edit-doc] replaces Section 1 and deletes a passage on a live tab, keeping Section 2 intact', async () => {
    const doc = await newDoc('# Section 1\n\nOld sentence in section 1.\n\nPassage to remove.\n\n# Section 2\n\nSection 2 intact.');
    const { port } = await startInProcess();
    const { token } = await openPersonSession(testDb.db, fx.ctx);
    const tab = openTab({ port, doc, token });
    cleanups.push(() => {
      tab.destroy();
    });
    await tab.synced;

    const { response } = await opened.core.editDoc(
      agent.ctx,
      doc.docItemId,
      {
        edits: [
          { oldText: 'Old sentence in section 1.', newText: 'New sentence in section 1.' },
          { oldText: '\n\nPassage to remove.', newText: '' },
        ],
      },
      `edit-${randomUUID()}`,
    );

    await waitFor(async () => (await operationRow(response.operationId)).appliedAt instanceof Date, {
      timeoutMs: 30_000,
      description: 'the edit is applied',
    });
    await waitFor(() => projectDocument(tab.document).markdown.includes('New sentence in section 1.'), {
      timeoutMs: 30_000,
      description: 'the tab to receive the edit',
    });

    const md = projectDocument(tab.document).markdown;
    expect(md).toBe('# Section 1\n\nNew sentence in section 1.\n\n# Section 2\n\nSection 2 intact.\n');
    await waitFor(async () => (await opened.core.getDoc(fx.ctx, doc.docItemId)).contentMd === md, {
      timeoutMs: 30_000,
      description: 'the projection is published',
    });
  }, 60_000);
});
