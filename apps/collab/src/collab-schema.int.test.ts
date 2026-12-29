import { randomUUID } from 'node:crypto';
import { DOC_EDITOR_SCHEMA_VERSION, WorkspaceId } from '@physalis/contracts';
import { openCollabStore, openCore, type CollabDocKey, type OpenedCore } from '@physalis/core';
import { createCoreFixture, openPersonSession, openTestDb, waitFor, writeDocState, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { withoutBlockIds } from '../test-kit/blocks.ts';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { rawState, V1_BLOCKS } from '../test-kit/v1-docs.ts';
import { blockIdProblems } from './block-ids.ts';
import { appendValue, projectDocument, readValue } from './projections.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the schema');
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const V1_MARKDOWN = (() => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, rawState());
  return projectDocument(doc).markdown;
})();

async function newDoc(contentMd = V1_MARKDOWN): Promise<CollabDocKey> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
}

async function newV1Doc(): Promise<CollabDocKey> {
  const doc = await newDoc();
  await writeDocState(testDb.db, { ...doc, state: rawState(), schemaVersion: 1 });
  return doc;
}

const PersistedRow = z.object({
  state: z.instanceof(Buffer).nullable(),
  schemaVersion: z.int(),
  revision: z.int(),
  projectionMd: z.string(),
  serializerVersion: z.int(),
});

async function persisted(doc: CollabDocKey) {
  const result = await testDb.pool.query(
    `select d.ydoc as "state", d.schema_version as "schemaVersion", i.revision, d.projection_md as "projectionMd", d.serializer_version as "serializerVersion"
       from items i join docs d on d.workspace_id = i.workspace_id and d.item_id = i.id where i.id = $1`,
    [doc.docItemId],
  );
  const row = PersistedRow.parse(result.rows[0]);
  const ydoc = new Y.Doc();
  try {
    if (row.state !== null) Y.applyUpdate(ydoc, row.state);
    return { ...row, value: readValue(ydoc), markdown: projectDocument(ydoc).markdown };
  } finally {
    ydoc.destroy();
  }
}

async function startServer(): Promise<{ server: CollabServer; port: number }> {
  const store = openCollabStore(testDb.connectionString);
  const server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => Promise.resolve(true), log: memoryLog() });
  const port = await server.listen(0, '127.0.0.1');
  cleanups.push(async () => {
    await server.close(2000);
    await store.close();
  });
  return { server, port };
}

async function tabOn(port: number, doc: CollabDocKey): Promise<Tab> {
  const { token } = await openPersonSession(testDb.db, fx.ctx);
  const tab = openTab({ port, doc, token });
  cleanups.push(() => {
    tab.destroy();
  });
  return tab;
}

describe('[collab:upgrade-written] the v1 doc upgrades on open, written at once', () => {
  it('[collab:upgrade-written] the tab receives the doc with an id; the binary with the id and the current version go together, the revision goes up once, the Markdown stays; opening again writes nothing', async () => {
    const doc = await newV1Doc();
    const before = await persisted(doc);
    expect(before).toMatchObject({ schemaVersion: 1, revision: 1 });
    expect(blockIdProblems(before.value).length).toBeGreaterThan(0);
    const { server, port } = await startServer();

    const tab = await tabOn(port, doc);
    await tab.synced;
    expect(blockIdProblems(readValue(tab.document))).toEqual([]);
    expect(withoutBlockIds(readValue(tab.document))).toEqual(V1_BLOCKS);

    const after = await persisted(doc);
    expect(after).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, revision: 2 });
    expect(after.value).toEqual(readValue(tab.document));
    expect(after.markdown).toBe(before.markdown);
    expect(after.projectionMd).toBe(before.projectionMd);

    tab.destroy();
    await server.close(2000);
    const again = await startServer();
    const reopened = await tabOn(again.port, doc);
    await reopened.synced;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await persisted(doc)).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, revision: 2 });
    expect(readValue(reopened.document)).toEqual(after.value);
  });
});

describe('[collab:schema-sweep] the sweep upgrades the docs nobody opened', () => {
  it('[collab:schema-sweep] upgrades the open and the closed one, the open one does not lose what the tab typed, the archived and the deleted ones stay; running it again writes nothing', async () => {
    const open = await newV1Doc();
    const closed = await newV1Doc();
    const archived = await newV1Doc();
    const deleted = await newV1Doc();
    await testDb.pool.query('update items set archived_at = now() where id = $1', [archived.docItemId]);
    await testDb.pool.query('update items set deleted_at = now() where id = $1', [deleted.docItemId]);
    const { server, port } = await startServer();

    const tab = await tabOn(port, open);
    const sweeping = Promise.all([
      server.upgradeStale(),
      tab.synced.then(() => {
        appendValue(tab.document, [{ type: 'p', children: [{ text: 'Typed during the sweep.' }] }]);
      }),
    ]);
    await sweeping;
    await waitFor(async () => (await persisted(open)).markdown.includes('Typed during the sweep.'), { timeoutMs: 10_000, description: 'the edit of the tab to be saved' });

    const openRow = await persisted(open);
    expect(openRow.schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(openRow.markdown).toBe(`${V1_MARKDOWN}\nTyped during the sweep.\n`);
    expect(blockIdProblems(openRow.value)).toEqual([]);

    const closedRow = await persisted(closed);
    expect(closedRow).toMatchObject({ schemaVersion: DOC_EDITOR_SCHEMA_VERSION, revision: 2, markdown: V1_MARKDOWN });
    expect(blockIdProblems(closedRow.value)).toEqual([]);

    for (const untouched of [archived, deleted]) {
      const row = await persisted(untouched);
      expect(row).toMatchObject({ schemaVersion: 1, revision: 1 });
      expect(blockIdProblems(row.value).length).toBeGreaterThan(0);
    }

    const revisions = [(await persisted(open)).revision, (await persisted(closed)).revision];
    await server.upgradeStale();
    expect([(await persisted(open)).revision, (await persisted(closed)).revision]).toEqual(revisions);
  });
});

describe('[collab:materialize-in-v2] the doc created by the API is born at the current version', () => {
  it('[collab:materialize-in-v2] the doc without a binary opens with an id on every block and the current schema_version', async () => {
    const doc = await newDoc('# New\n\nCreated by the API.\n\n* one\n* two\n');
    expect(await persisted(doc)).toMatchObject({ state: null, schemaVersion: 1 });
    const { port } = await startServer();

    const tab = await tabOn(port, doc);
    await tab.synced;
    expect(blockIdProblems(readValue(tab.document))).toEqual([]);

    const row = await persisted(doc);
    expect(row.schemaVersion).toBe(DOC_EDITOR_SCHEMA_VERSION);
    expect(row.revision).toBe(1);
    expect(row.value).toEqual(readValue(tab.document));
    expect(row.markdown).toBe('# New\n\nCreated by the API.\n\n* one\n* two\n');
  });
});
