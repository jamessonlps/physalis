import { DocId, WorkspaceId, collabDocumentName } from '@physalis/contracts';
import { openCollabStore, openCore, type CollabDocKey, type CollabStore, type OpenedCore } from '@physalis/core';
import { createCoreFixture, openPersonSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { z } from 'zod';
import { memoryLog } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { createCollabServer, type CollabServer } from './server.ts';

let testDb: TestDb;
let opened: OpenedCore;
let store: CollabStore;
let server: CollabServer;
let port: number;
let aurora: CoreFixture;
let breeze: CoreFixture;
let auroraDoc: CollabDocKey;
let breezeDoc: CollabDocKey;
const tabs: Tab[] = [];

async function newDoc(fx: CoreFixture, contentMd: string): Promise<CollabDocKey> {
  const { response } = await opened.core.createDoc(fx.ctx, { title: 'Doc do collab', location: { kind: 'space', id: fx.spaceId }, contentMd }, `doc-${randomUUID()}`);
  return { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: response.id };
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
  store = openCollabStore(testDb.connectionString);
  server = createCollabServer({ store, allowedOrigins: [ORIGIN], debounceMs: 50, idleUnloadMs: 600_000, health: () => Promise.resolve(true), log: memoryLog() });
  port = await server.listen(0, '127.0.0.1');
  aurora = await createCoreFixture(testDb.db, 'Aurora do collab');
  breeze = await createCoreFixture(testDb.db, 'Breeze of collab');
  auroraDoc = await newDoc(aurora, 'Text of Aurora.');
  breezeDoc = await newDoc(breeze, 'Text of the doc from Breeze.');
});

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.destroy();
});

afterAll(async () => {
  await server.close(2000);
  await store.close();
  await opened.close();
  await testDb.dispose();
});

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const created = openTab(options);
  tabs.push(created);
  return created;
}

const HashRow = z.object({ hash: z.string() });

async function docTables(): Promise<string> {
  const result = await testDb.pool.query(
    `select md5(
       (select coalesce(string_agg(to_jsonb(d)::text, '|' order by d.item_id), '') from docs d) ||
       (select coalesce(string_agg(to_jsonb(i)::text, '|' order by i.id), '') from items i) ||
       (select coalesce(string_agg(to_jsonb(o)::text, '|' order by o.id), '') from doc_operations o)
     ) as hash`,
  );
  return HashRow.parse(result.rows[0]).hash;
}

const StateRow = z.object({ state: z.instanceof(Buffer).nullable() });

async function storedText(doc: CollabDocKey, field: string): Promise<string> {
  const result = await testDb.pool.query('select ydoc as "state" from docs where item_id = $1', [doc.docItemId]);
  const { state } = StateRow.parse(result.rows[0]);
  const ydoc = new Y.Doc();
  try {
    if (state !== null) Y.applyUpdate(ydoc, state);
    return ydoc.getText(field).toJSON();
  } finally {
    ydoc.destroy();
  }
}

function within<T>(promise: Promise<T>, ms: number): Promise<T | 'timed out'> {
  return Promise.race([promise, new Promise<'timed out'>((resolve) => setTimeout(() => {
        resolve('timed out');
      }, ms))]);
}

describe('[collab:doc-from-other-workspace] the doc name does not cross workspaces', () => {
  it('[collab:doc-from-other-workspace] a doc from another workspace, a person from another workspace and a malformed name: the same forbidden refusal, without loading or writing', async () => {
    const auroraToken = (await openPersonSession(testDb.db, aurora.ctx)).token;
    const breezeToken = (await openPersonSession(testDb.db, breeze.ctx)).token;
    const canonical = collabDocumentName(auroraDoc.workspaceId, auroraDoc.docItemId);
    const before = await docTables();

    const attempts: [string, Tab][] = [
      ['the doc from Breeze in the workspace from Breeze, without being a member', tab({ port, doc: breezeDoc, token: auroraToken })],
      ['the doc from Breeze in the workspace of Aurora', tab({ port, doc: { workspaceId: auroraDoc.workspaceId, docItemId: breezeDoc.docItemId }, token: auroraToken })],
      ['the doc of Aurora with the session of who is only from Breeze', tab({ port, doc: auroraDoc, token: breezeToken })],
      ['name with three parts', tab({ port, doc: auroraDoc, token: auroraToken, name: `${canonical}:${randomUUID()}` })],
      ['id that is not UUID', tab({ port, doc: auroraDoc, token: auroraToken, name: `${auroraDoc.workspaceId}:not-a-uuid` })],
      ['workspace and doc in uppercase', tab({ port, doc: auroraDoc, token: auroraToken, name: canonical.toUpperCase() })],
      ['only the doc in uppercase', tab({ port, doc: auroraDoc, token: auroraToken, name: `${auroraDoc.workspaceId}:${auroraDoc.docItemId.toUpperCase()}` })],
      ['path with ..', tab({ port, doc: auroraDoc, token: auroraToken, name: `../${canonical}` })],
      ['doc com ..', tab({ port, doc: auroraDoc, token: auroraToken, name: `${auroraDoc.workspaceId}:../${auroraDoc.docItemId}` })],
      ['workspace that does not exist', tab({ port, doc: { workspaceId: WorkspaceId.parse(randomUUID()), docItemId: auroraDoc.docItemId }, token: auroraToken })],
    ];
    for (const [what, attempt] of attempts) expect(await within(attempt.denied, 5000), what).toBe('forbidden');

    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    expect(await docTables()).toBe(before);

    const own = tab({ port, doc: auroraDoc, token: auroraToken });
    await own.synced;
    expect(server.hocuspocus.getDocumentsCount()).toBe(1);
  });
});

describe('[collab:ended-session] an ended session neither opens nor writes', () => {
  async function person() {
    const password = randomBytes(18).toString('base64url');
    const email = `person-${randomUUID()}@example.test`;
    const account = await opened.core.createAccount({ email, displayName: 'Person of collab', workspaceName: 'Workspace of the person', password });
    const login = async () => {
      const result = await opened.core.login({ email, password }, new Date());
      if (result === null) throw new Error('the login should succeed');
      return result.session.token;
    };
    const ctx = { workspaceId: account.workspaceId, actorId: account.actorId };
    const space = (await opened.core.createSpace(ctx, { name: 'Space of the person' }, `space-${randomUUID()}`)).response;
    const { response } = await opened.core.createDoc(ctx, { title: "The person's doc", location: { kind: 'space', id: space.id }, contentMd: 'Start.' }, `doc-${randomUUID()}`);
    return { userId: account.userId, password, doc: { workspaceId: WorkspaceId.parse(account.workspaceId), docItemId: DocId.parse(response.id) }, login };
  }

  it('[collab:ended-session] after the logout and the password change, the new connection is refused', async () => {
    const someone = await person();
    const [loggedOut, kept, revoked] = [await someone.login(), await someone.login(), await someone.login()];

    await opened.core.logout(loggedOut, new Date());
    expect(await within(tab({ port, doc: someone.doc, token: loggedOut }).denied, 5000)).toBe('forbidden');

    await opened.core.changePassword(someone.userId, kept, { currentPassword: someone.password, newPassword: randomBytes(18).toString('base64url') }, new Date());
    expect(await within(tab({ port, doc: someone.doc, token: revoked }).denied, 5000)).toBe('forbidden');
    await tab({ port, doc: someone.doc, token: kept }).synced;
  });

  it('[collab:ended-session] a connection opened before the logout, or the password change, stops writing: the next edit closes it with forbidden and does not reach the database', async () => {
    const someone = await person();
    for (const end of ['logout', 'password change'] as const) {
      const [token, other] = [await someone.login(), await someone.login()];
      const open = tab({ port, doc: someone.doc, token });
      await open.synced;
      const field = `field-${randomUUID().slice(0, 8)}`;

      open.document.getText(field).insert(0, 'before');
      await waitFor(async () => (await storedText(someone.doc, field)) === 'before', { timeoutMs: 10_000, description: `the edit before the ${end} is saved` });

      if (end === 'logout') await opened.core.logout(token, new Date());
      else {
        const password = randomBytes(18).toString('base64url');
        await opened.core.changePassword(someone.userId, other, { currentPassword: someone.password, newPassword: password }, new Date());
        someone.password = password;
      }
      open.document.getText(field).insert(5, ' after');

      expect(await within(open.closed, 5000), end).toBe('forbidden');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await storedText(someone.doc, field), end).toBe('before');
    }
  });
});
