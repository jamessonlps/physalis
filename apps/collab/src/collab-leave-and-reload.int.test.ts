import { randomUUID } from 'node:crypto';
import { WorkspaceId, collabDocumentName } from '@physalis/contracts';
import { openCollabStore, openCore, type CollabDocKey, type OpenedCore } from '@physalis/core';
import { createCoreFixture, openPersonSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab } from '../test-kit/tabs.ts';
import { projectDocument } from './projections.ts';
import { SHARED_TYPE } from './schema.ts';
import { createCollabServer, type CollabServer } from './server.ts';

let testDb: TestDb;
let opened: OpenedCore;
let fx: CoreFixture;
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
  fx = await createCoreFixture(testDb.db, 'Leave and come back workspace');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PersistedRow = z.object({ state: z.instanceof(Buffer).nullable() });

async function persistedMarkdown(doc: CollabDocKey): Promise<string> {
  const result = await testDb.pool.query('select ydoc as "state" from docs where item_id = $1', [doc.docItemId]);
  const row = PersistedRow.parse(result.rows[0]);
  const ydoc = new Y.Doc();
  try {
    if (row.state !== null) Y.applyUpdate(ydoc, row.state);
    return projectDocument(ydoc).markdown;
  } finally {
    ydoc.destroy();
  }
}

async function startCollab(): Promise<{ server: CollabServer; port: number }> {
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({
    store,
    allowedOrigins: [ORIGIN],
    debounceMs: 300,
    idleUnloadMs: 0,
    sweepEveryMs: 600_000,
    health: () => Promise.resolve(true),
    log: memoryLog(),
  });
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await server.close(2000);
    await store.close();
  });
  return { server, port };
}

describe('[collab:edit-leave-and-return] the edit from the tab that leaves before the debounce is written and does not come back', () => {
  it('[collab:edit-leave-and-return] deletes a stretch and disconnects at once: the doc stays loaded, is written on the debounce and, after the sweep, the new load does not bring the stretch back', async () => {
    const { response } = await opened.core.createDoc(
      fx.ctx,
      { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd: 'First paragraph.\n\nPassage to delete.\n\nThird paragraph.' },
      `doc-${randomUUID()}`,
    );
    const doc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
    const name = collabDocumentName(doc.workspaceId, doc.docItemId);
    const { server, port } = await startCollab();
    const { token } = await openPersonSession(testDb.db, fx.ctx);
    const tab = openTab({ port, doc, token });
    await tab.synced;
    expect(projectDocument(tab.document).markdown).toContain('Passage to delete.');

    tab.document.get(SHARED_TYPE, Y.XmlText).delete(1, 1);
    expect(projectDocument(tab.document).markdown).not.toContain('Passage to delete.');
    tab.destroy();

    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
    await waitFor(async () => !(await persistedMarkdown(doc)).includes('Passage to delete.'), { timeoutMs: 10_000, description: 'the deletion to be saved' });
    expect(server.hocuspocus.documents.get(name)?.getConnections()).toHaveLength(0);

    await server.sweep();
    await waitFor(() => server.hocuspocus.getDocumentsCount() === 0, { timeoutMs: 10_000, description: 'the doc to be unloaded' });
    await server.keep(doc);
    const reloaded = server.hocuspocus.documents.get(name);
    expect(reloaded).toBeDefined();
    expect(reloaded && projectDocument(reloaded).markdown).toBe('First paragraph.\n\nThird paragraph.\n');
    expect(await persistedMarkdown(doc)).toBe('First paragraph.\n\nThird paragraph.\n');
    await waitFor(async () => !(await opened.core.getDoc(fx.ctx, doc.docItemId)).contentMd.includes('Passage to delete.'), {
      timeoutMs: 10_000,
      description: 'the projection loses the passage',
    });
    expect((await opened.core.getDoc(fx.ctx, doc.docItemId)).contentMd).toContain('Third paragraph.');
  }, 60_000);
});
