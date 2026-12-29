import { WorkspaceId } from '@physalis/contracts';
import { DOC_OPS, openCollabStore, openCore, openQueueRuntime, type CollabDocKey, type OpenedCore } from '@physalis/core';
import { createCoreFixture, insertDocOperationRow, openPersonSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { createDocOpsHandler } from './operations.ts';
import { createCollabServer } from './server.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the collab in Trash');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startInProcess(): Promise<number> {
  const log = memoryLog();
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => runtime.health(), log });
  const handler = createDocOpsHandler({ store, server, log });
  const runtime = openQueueRuntime(testDb.connectionString, { queues: [DOC_OPS], handlers: [handler], pollingIntervalSeconds: 0.5, log });
  await runtime.start();
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await runtime.stop({ timeoutMs: 2000 });
    await server.close(2000);
    await store.close();
  });
  return port;
}

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const created = openTab(options);
  cleanups.push(() => {
    created.destroy();
  });
  return created;
}

async function newDoc(): Promise<CollabDocKey> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc open', location: { kind: 'space', id: fx.spaceId }, contentMd: 'Start.' }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
}

const StateRow = z.object({ state: z.instanceof(Buffer).nullable(), revision: z.int() });

async function persisted(doc: CollabDocKey) {
  const result = await testDb.pool.query('select d.ydoc as "state", i.revision from items i join docs d on d.item_id = i.id where i.id = $1', [doc.docItemId]);
  return StateRow.parse(result.rows[0]);
}

async function errorCodeOf(id: string): Promise<string | null> {
  const result = await testDb.pool.query<{ error_code: string | null }>('select error_code from doc_operations where id = $1', [id]);
  return result.rows[0]?.error_code ?? null;
}

describe('[collab:trashed-doc-closed] archiving or deleting the open doc closes its tabs without writing', () => {
  for (const action of ['archive', 'delete'] as const) {
    it(`[collab:trashed-doc-closed] ${action}: the open tabs drop with forbidden, the binary does not change and the pending operation ends in doc_not_found`, async () => {
      const port = await startInProcess();
      const doc = await newDoc();
      const token = (await openPersonSession(testDb.db, fx.ctx)).token;
      const first = tab({ port, doc, token });
      const second = tab({ port, doc, token });
      await Promise.all([first.synced, second.synced]);
      first.document.getText('field').insert(0, 'before');
      await waitFor(async () => (await persisted(doc)).state !== null && first.stateless.length > 0, { timeoutMs: 10_000, description: 'the collab saves the edit from before' });
      await waitFor(async () => (await persisted(doc)).revision > 1 && second.document.getText('field').toJSON() === 'before', { timeoutMs: 10_000, description: 'the second tab sees the edit' });
      const before = await persisted(doc);
      const pending = await insertDocOperationRow(testDb.db, { workspaceId: fx.workspaceId, docItemId: doc.docItemId, actorId: fx.agentActorId });

      if (action === 'archive') await opened.core.archiveDoc(fx.ctx, doc.docItemId, `archive-${randomUUID()}`);
      else await opened.core.deleteDoc(fx.ctx, doc.docItemId, `delete-${randomUUID()}`);

      expect(await first.closed).toBe('forbidden');
      expect(await second.closed).toBe('forbidden');
      await waitFor(async () => (await errorCodeOf(pending.id)) !== null, { timeoutMs: 10_000, description: 'the pending operation to fail' });
      expect(await errorCodeOf(pending.id)).toBe('doc_not_found');
      first.document.getText('field').insert(0, 'after');
      const after = await persisted(doc);
      expect(after.state?.equals(before.state ?? Buffer.alloc(0))).toBe(true);
      expect(after.revision).toBe(before.revision + 1);
      expect(await tab({ port, doc, token }).denied).toBe('forbidden');
    });
  }
});
