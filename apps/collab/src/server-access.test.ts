import { DOC_EDITOR_SCHEMA_VERSION, DocId, WorkspaceId, collabDocumentName } from '@physalis/contracts';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { harness, upgradeStatus } from '../test-kit/harness.ts';
import { ORIGIN, openTab, type Tab } from '../test-kit/tabs.ts';
import { originAllowed, pathnameOf, sessionTokenFrom } from './request.ts';

const CURRENT_SCHEMA_PATH = `/collab?schema=${String(DOC_EDITOR_SCHEMA_VERSION)}`;

const servers = harness();
const tabs: Tab[] = [];

function tab(options: Parameters<typeof openTab>[0]): Tab {
  const opened = openTab(options);
  tabs.push(opened);
  return opened;
}

afterEach(async () => {
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});

describe('[collab:origin-and-session] the Origin and the cookie decide who opens the doc', () => {
  it('[collab:origin-and-session] an upgrade without an Origin, or with one from outside, gets 403 before the WebSocket, without querying the database', async () => {
    const { port, store } = await servers.start();

    expect(await upgradeStatus(port, CURRENT_SCHEMA_PATH)).toBe(403);
    expect(await upgradeStatus(port, CURRENT_SCHEMA_PATH, { Origin: 'http://evil.example' })).toBe(403);
    expect(await upgradeStatus(port, CURRENT_SCHEMA_PATH, { Origin: 'http://localhost:5173.evil.example' })).toBe(403);
    expect(store.calls).toEqual([]);
    expect(await upgradeStatus(port, CURRENT_SCHEMA_PATH, { Origin: ORIGIN })).toBe(101);
  });

  it('[collab:origin-and-session] with an empty origin list, no upgrade gets through', async () => {
    const { port } = await servers.start({ allowedOrigins: [] });
    expect(await upgradeStatus(port, '/collab', { Origin: ORIGIN })).toBe(403);
  });

  it('[collab:origin-and-session] no cookie, invalid session, doc from another workspace, nonexistent or archived doc: the same forbidden refusal, and nothing is loaded', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Secret' });
    const archived = store.addDoc({ projectionMd: 'Archived', visible: false });
    const token = store.addSession();
    const otherWorkspace = WorkspaceId.parse(randomUUID());
    const otherDoc = store.addDoc({ workspaceId: otherWorkspace });
    const foreignToken = store.addSession(otherWorkspace);

    const reasons = await Promise.all(
      [
        tab({ port, doc }),
        tab({ port, doc, token: 'session-that-does-not-exist' }),
        tab({ port, doc: { ...doc, docItemId: DocId.parse(randomUUID()) }, token }),
        tab({ port, doc: archived, token }),
        tab({ port, doc: { workspaceId: doc.workspaceId, docItemId: otherDoc.docItemId }, token }),
        tab({ port, doc, token: foreignToken }),
        tab({ port, doc, token, name: 'name-that-is-not-a-doc' }),
        tab({ port, doc, token: '' }),
      ].map((opened) => opened.denied),
    );

    expect(reasons).toEqual(Array.from({ length: 8 }, () => 'forbidden'));
    expect(store.count('load')).toBe(0);
    expect(store.count('store')).toBe(0);
    expect(store.count('materialize')).toBe(0);
  });

  it('[collab:origin-and-session] a valid session of a workspace member opens the doc', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Hello' });
    const opened = tab({ port, doc, token: store.addSession() });

    await opened.synced;
    expect(store.count('authorize')).toBeGreaterThanOrEqual(2);
    expect(store.count('load')).toBe(1);
  });

  it('[collab:doc-from-other-workspace] the same doc under another name (uppercase) is refused, without loading a second copy', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Hello' });
    const token = store.addSession();
    const name = collabDocumentName(doc.workspaceId, doc.docItemId);

    expect(await tab({ port, doc, token, name: name.toUpperCase() }).denied).toBe('forbidden');
    expect(await tab({ port, doc, token, name: `${doc.workspaceId}:${doc.docItemId.toUpperCase()}` }).denied).toBe('forbidden');
    expect(store.count('authorize')).toBe(0);
    expect(store.count('load')).toBe(0);
  });

  it('[collab:ended-session] a session that ends with the tab open: the next message closes the connection with forbidden, and none of it is written', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Hello' });
    const token = store.addSession();
    const opened = tab({ port, doc, token });
    await opened.synced;
    const stored = store.count('store');

    store.sessions.delete(token);
    opened.document.getText('field').insert(0, 'after the end of the session');

    expect(await opened.closed).toBe('forbidden');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(store.count('store')).toBe(stored);
  });

  it('[collab:origin-and-session] the cookie is read among others, the Origin must be exact and the path ignores the query', () => {
    expect(sessionTokenFrom(undefined)).toBeNull();
    expect(sessionTokenFrom('')).toBeNull();
    expect(sessionTokenFrom('other=1; theme=dark')).toBeNull();
    expect(sessionTokenFrom('physalis_session=')).toBeNull();
    expect(sessionTokenFrom('=loose; physalis_session_x=1')).toBeNull();
    expect(sessionTokenFrom('other=1;  physalis_session=abc ; x=2')).toBe('abc');
    expect(originAllowed(undefined, [ORIGIN])).toBe(false);
    expect(originAllowed(`${ORIGIN}/`, [ORIGIN])).toBe(false);
    expect(originAllowed(ORIGIN, [ORIGIN])).toBe(true);
    expect(pathnameOf(CURRENT_SCHEMA_PATH)).toBe('/collab');
    expect(pathnameOf('/collab/../api')).toBe('/api');
    expect(collabDocumentName(WorkspaceId.parse(randomUUID()), DocId.parse(randomUUID()))).toMatch(/^[0-9a-f-]{36}:[0-9a-f-]{36}$/);
  });
});

describe('[collab:old-schema-blocked] the editor schema is versioned', () => {
  it('[collab:old-schema-blocked] a client without a schema or with another one gets schema_outdated, without loading or writing', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Text' });
    const token = store.addSession();

    const reasons = await Promise.all([tab({ port, doc, token, schema: null }), tab({ port, doc, token, schema: String(DOC_EDITOR_SCHEMA_VERSION - 1) }), tab({ port, doc, token, schema: String(DOC_EDITOR_SCHEMA_VERSION + 1) })].map((opened) => opened.denied));

    expect(reasons).toEqual(['schema_outdated', 'schema_outdated', 'schema_outdated']);
    expect(store.count('authorize')).toBe(0);
    expect(store.count('load')).toBe(0);
    expect(store.count('store')).toBe(0);
  });

  it('[collab:old-schema-blocked] a doc written by a newer schema gets schema_unsupported, without loading or writing', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'From the future', schemaVersion: DOC_EDITOR_SCHEMA_VERSION + 1 });

    expect(await tab({ port, doc, token: store.addSession() }).denied).toBe('schema_unsupported');
    expect(store.count('load')).toBe(0);
    expect(store.count('materialize')).toBe(0);
    expect(store.count('store')).toBe(0);
    expect(store.doc(doc).state).toBeNull();
  });
});
