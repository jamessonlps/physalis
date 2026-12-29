import { DocLocation, DocOperationId, GetDocVersionToolOutput, ListDocVersionsToolOutput, WorkspaceId } from '@physalis/contracts';
import { createCore, openCollabStore, type ApiCore, type CollabDocKey, type CollabStore } from '@physalis/core';
import {
  buildWorld,
  collabStoreInput,
  createAgentActor,
  createChatConversation,
  endSession,
  insertChatMessage,
  insertDocOperationRow,
  newAgentGrant,
  newReadToken,
  openTestDb,
  operationContent,
  sessionUsage,
  TEST_SERIALIZER_VERSION,
  versionContent,
  type TestDb,
  type World,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, jsonOf, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const key = () => `versions-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let store: CollabStore;
let api: RunningApi;
let small: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  store = openCollabStore(testDb.connectionString);
  api = await startApi(core, clock);
  small = await startApi(core, clock, { responseTokenLimit: 600 });
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await small.close();
  await api.close();
  await store.close();
  await testDb.dispose();
});

type Doc = CollabDocKey & { readonly ref: string; markdown: string };

async function newDoc(contentMd: string, listId = world.listDirect): Promise<Doc> {
  const { response } = await core.createDoc(world.fx.ctx, { title: 'Doc with versions', location: DocLocation.parse({ kind: 'list', id: listId }), contentMd }, key());
  const doc = { workspaceId: WorkspaceId.parse(world.fx.workspaceId), docItemId: response.id, ref: response.ref, markdown: contentMd };
  await store.storeBaseline({ ...doc, ...versionContent(contentMd), schemaVersion: 2, serializerVersion: TEST_SERIALIZER_VERSION });
  return doc;
}

async function applied(doc: Doc, after: string, row: { readonly actorId: string; readonly sessionId?: string; readonly kind?: 'append' | 'undo'; readonly undoneSession?: string }): Promise<void> {
  const inserted = await insertDocOperationRow(testDb.db, {
    workspaceId: doc.workspaceId,
    docItemId: doc.docItemId,
    actorId: row.actorId,
    sessionId: row.sessionId ?? null,
    kind: row.kind ?? 'append',
    ...(row.kind === 'undo' ? { contentMd: '', payload: { sessionId: row.undoneSession } } : {}),
  });
  const operationId = DocOperationId.parse(inserted.id);
  await store.store(
    collabStoreInput({
      ...doc,
      state: new Uint8Array(randomBytes(16)),
      projectionMd: after,
      appliedOperationIds: [operationId],
      schemaVersion: 2,
      operationContents: [operationContent(operationId, doc.markdown, after)],
    }),
  );
  doc.markdown = after;
}

async function undoneDoc() {
  const doc = await newDoc("The person's text.");
  const { agentActorId, grant } = await newAgentGrant(testDb, world, { now: clock.now() });
  await applied(doc, "The person's text.\n\nFrom the agent.", { actorId: agentActorId, sessionId: grant.sessionId });
  await applied(doc, "The person's text.", { actorId: world.fx.actorId, kind: 'undo', undoneSession: grant.sessionId });
  return { doc, grant };
}

async function reader(root?: { kind: 'space' | 'list'; id: string }) {
  const { token } = await newReadToken(core, world, testDb, root, clock.now());
  return connectClient(api.mcpUrl, token);
}

describe('[mcp:version-reads-over-http] the version history reads of the agent over MCP', () => {
  it('[mcp:version-reads-over-http] list_doc_versions: newest first, the current one, the session of the agent version and the trace_id', async () => {
    const { doc, grant } = await undoneDoc();
    const mcp = await reader();
    try {
      const page = structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput);
      expect(page.items.map((version) => [version.seq, version.via, version.current])).toEqual([
        [3, 'undo', true],
        [2, 'mcp', false],
        [1, 'baseline', false],
      ]);
      expect(page.current).toBe(page.items[0]?.id);
      expect(page.items[1]?.origin).toMatchObject({ kind: 'session', sessionId: grant.sessionId });
      expect(page.trace_id).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] the version of a session undo says the session it undid, by the person', async () => {
    const { doc, grant } = await undoneDoc();
    const mcp = await reader();
    try {
      const reply = await mcp.call('list_doc_versions', { doc: doc.ref });
      const [undo] = structured(reply, ListDocVersionsToolOutput).items;
      expect(undo).toMatchObject({ via: 'undo', origin: { kind: 'session', sessionId: grant.sessionId }, authors: [{ id: world.fx.actorId, kind: 'user' }] });
      expect(jsonOf(reply)).toContain('"via":"undo"');
      if (undo?.origin.kind !== 'session') throw new Error('the undo version should come from the session');
      expect(undo.origin.sessionName.trim()).not.toBe('');
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] the limit cuts the page and the cursor goes on', async () => {
    const { doc } = await undoneDoc();
    const mcp = await reader();
    try {
      const first = structured(await mcp.call('list_doc_versions', { doc: doc.ref, limit: 2 }), ListDocVersionsToolOutput);
      expect(first.items.map((version) => version.seq)).toEqual([3, 2]);
      expect(first.nextCursor).not.toBeNull();
      const rest = structured(await mcp.call('list_doc_versions', { doc: doc.ref, limit: 2, cursor: first.nextCursor }), ListDocVersionsToolOutput);
      expect(rest.items.map((version) => version.seq)).toEqual([1]);
      expect(rest.nextCursor).toBeNull();
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] get_doc_version with the previous version: the text of the version and what it removed', async () => {
    const { doc } = await undoneDoc();
    const mcp = await reader();
    try {
      const [undo] = structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput).items;
      const read = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: undo?.id }), GetDocVersionToolOutput);
      expect(read.version.via).toBe('undo');
      expect(read.compare).toBe('previous');
      expect(read.text?.contentMd.trim()).toBe("The person's text.");
      expect(read.nextOffset).toBeNull();
      expect(read.hunks.map((hunk) => [hunk.kind, hunk.before.map((block) => block.markdown)])).toEqual([['removed', ['From the agent.']]]);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] get_doc_version with the current one: what bringing the agent version back would change', async () => {
    const { doc } = await undoneDoc();
    const mcp = await reader();
    try {
      const [, agentVersion] = structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput).items;
      const read = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: agentVersion?.id, compare: 'current' }), GetDocVersionToolOutput);
      expect(read.compare).toBe('current');
      expect(read.hunks.map((hunk) => [hunk.kind, hunk.before.map((block) => block.markdown)])).toEqual([['removed', ['From the agent.']]]);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a long text and many passages are cut at the size limit and go on by offset and by cursor', async () => {
    const paragraphs = Array.from({ length: 30 }, (_unused, index) => `Paragraph ${String(index)} with a reasonably long text to the cut.`);
    const doc = await newDoc('Beginning.');
    await applied(doc, ['Beginning.', ...paragraphs].join('\n\n'), { actorId: world.fx.actorId });
    const { token } = await newReadToken(core, world, testDb, undefined, clock.now());
    const mcp = await connectClient(small.mcpUrl, token);
    try {
      const { current } = structured(await mcp.call('list_doc_versions', { doc: doc.ref, limit: 1 }), ListDocVersionsToolOutput);
      const first = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: current }), GetDocVersionToolOutput);
      expect(first.nextOffset).not.toBeNull();
      const second = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: current, offset: first.nextOffset }), GetDocVersionToolOutput);
      expect(second.text?.offset).toBe(first.nextOffset);
      let page = second;
      while (page.nextOffset !== null) page = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: current, offset: page.nextOffset }), GetDocVersionToolOutput);
      expect(page.hunkCount).toBeGreaterThan(0);
      if (page.nextCursor !== null) {
        const more = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: current, cursor: page.nextCursor }), GetDocVersionToolOutput);
        expect(more.text).toBeNull();
        expect(more.hunks.length).toBeGreaterThan(0);
      }
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a doc outside the token root, archived or of another doc is not_found, like one that does not exist', async () => {
    const outside = await newDoc('Outside.', world.listInOtherSpace);
    const { doc } = await undoneDoc();
    const mcp = await reader({ kind: 'space', id: world.space });
    try {
      const missing = errorOf(await mcp.call('list_doc_versions', { doc: 'DOC-999999' }));
      expect(errorOf(await mcp.call('list_doc_versions', { doc: outside.ref }))).toMatchObject({ code: missing.code, details: missing.details });
      expect(missing.code).toBe('not_found');
      const [ofOutside] = (await core.listDocVersions(world.fx.ctx, outside.ref, {})).items;
      expect(errorOf(await mcp.call('get_doc_version', { doc: doc.ref, versionId: ofOutside?.id })).code).toBe('not_found');
      await core.archiveDoc(world.fx.ctx, doc.ref, key());
      expect(errorOf(await mcp.call('list_doc_versions', { doc: doc.ref })).code).toBe('not_found');
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a doc in a "Local only" space is not_found', async () => {
    const doc = await newDoc('Local only.', world.listInOtherSpace);
    await core.setSpaceAiPolicy(world.fx.ctx, world.otherSpace, { aiPolicy: 'local_only' }, key());
    const mcp = await reader();
    try {
      expect(errorOf(await mcp.call('list_doc_versions', { doc: doc.ref })).code).toBe('not_found');
    } finally {
      await mcp.close();
      await core.setSpaceAiPolicy(world.fx.ctx, world.otherSpace, { aiPolicy: 'allowed' }, key());
    }
  });

  it('[mcp:version-reads-over-http] the reads need no creation session and spend no quota; an offset beyond the text is a validation error', async () => {
    const { doc } = await undoneDoc();
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const page = structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput);
      const read = structured(await mcp.call('get_doc_version', { doc: doc.docItemId, versionId: page.current }), GetDocVersionToolOutput);
      expect(read.version.id).toBe(page.current);
      expect(errorOf(await mcp.call('get_doc_version', { doc: doc.ref, versionId: page.current, offset: 10_000 })).code).toBe('validation');
      expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
      await endSession(core, world.fx.ctx, grant.sessionId);
      expect(structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput).items).toHaveLength(3);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] the Brain version reaches the agent with no conversation nor message, by the real core', async () => {
    const doc = await newDoc('A.');
    const brain = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Brain', systemKey: 'brain' });
    const { item: conversation } = await createChatConversation(testDb.db, { workspaceId: world.fx.workspaceId, authorActorId: world.fx.actorId });
    const message = await insertChatMessage(testDb.db, { workspaceId: world.fx.workspaceId, conversationItemId: conversation.id, role: 'assistant' });
    const row = await insertDocOperationRow(testDb.db, {
      workspaceId: doc.workspaceId,
      docItemId: doc.docItemId,
      actorId: brain.id,
      kind: 'edit',
      contentMd: '',
      payload: { mode: 'replace_doc', contentMd: 'By the Brain.' },
      key: `${message.id}:1`,
    });
    const operationId = DocOperationId.parse(row.id);
    await store.store(
      collabStoreInput({ ...doc, state: new Uint8Array(randomBytes(16)), projectionMd: 'By the Brain.', appliedOperationIds: [operationId], schemaVersion: 2, operationContents: [operationContent(operationId, doc.markdown, 'By the Brain.')] }),
    );
    expect((await core.listDocVersions(world.fx.ctx, doc.ref, {})).items[0]?.origin).toEqual({ kind: 'brain', conversationId: conversation.id, messageId: message.id });
    const mcp = await reader();
    try {
      const reply = await mcp.call('list_doc_versions', { doc: doc.ref });
      const [newest] = structured(reply, ListDocVersionsToolOutput).items;
      expect(newest).toMatchObject({ via: 'brain', origin: { kind: 'brain' } });
      const read = await mcp.call('get_doc_version', { doc: doc.ref, versionId: newest?.id });
      expect(structured(read, GetDocVersionToolOutput).version.origin).toEqual({ kind: 'brain' });
      for (const text of [JSON.stringify(reply), JSON.stringify(read)]) {
        expect(text).not.toContain(conversation.id);
        expect(text).not.toContain(message.id);
      }
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a doc in the "Trash" is not_found, in both reads', async () => {
    const { doc } = await undoneDoc();
    const [newest] = (await core.listDocVersions(world.fx.ctx, doc.ref, {})).items;
    await core.deleteDoc(world.fx.ctx, doc.ref, key());
    const mcp = await reader();
    try {
      expect(errorOf(await mcp.call('list_doc_versions', { doc: doc.ref })).code).toBe('not_found');
      expect(errorOf(await mcp.call('get_doc_version', { doc: doc.ref, versionId: newest?.id })).code).toBe('not_found');
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a limit outside 1 to 50 is a validation error on limit', async () => {
    const { doc } = await undoneDoc();
    const mcp = await reader();
    try {
      for (const limit of [0, 51]) {
        expect(errorOf(await mcp.call('list_doc_versions', { doc: doc.ref, limit })), String(limit)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'limit'] }] } });
      }
      expect(structured(await mcp.call('list_doc_versions', { doc: doc.ref, limit: 50 }), ListDocVersionsToolOutput).items).toHaveLength(3);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] the cursor of the passages goes stale when the current version changes', async () => {
    const paragraphs = Array.from({ length: 30 }, (_unused, index) => `Passage ${String(index)} with a reasonably long text to the cut.`);
    const doc = await newDoc(paragraphs.join('\n\n'));
    const [baseline] = (await core.listDocVersions(world.fx.ctx, doc.ref, {})).items;
    await applied(doc, paragraphs.map((text, index) => (index % 2 === 0 ? `${text} Changed.` : text)).join('\n\n'), { actorId: world.fx.actorId });
    const { token } = await newReadToken(core, world, testDb, undefined, clock.now());
    const mcp = await connectClient(small.mcpUrl, token);
    try {
      let page = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: baseline?.id, compare: 'current' }), GetDocVersionToolOutput);
      while (page.nextOffset !== null) page = structured(await mcp.call('get_doc_version', { doc: doc.ref, versionId: baseline?.id, compare: 'current', offset: page.nextOffset }), GetDocVersionToolOutput);
      expect(page.nextCursor).not.toBeNull();
      await applied(doc, `${doc.markdown}\n\nOne more.`, { actorId: world.fx.actorId });
      expect(errorOf(await mcp.call('get_doc_version', { doc: doc.ref, versionId: baseline?.id, compare: 'current', cursor: page.nextCursor }))).toMatchObject({
        code: 'validation',
        details: { issues: [{ path: ['cursor'], code: 'cursor_stale' }] },
      });
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] a doc with no version yet: an empty page and no current version', async () => {
    const { response } = await core.createDoc(world.fx.ctx, { title: 'Never open', location: DocLocation.parse({ kind: 'list', id: world.listDirect }), contentMd: 'No version.' }, key());
    const mcp = await reader();
    try {
      const reply = await mcp.call('list_doc_versions', { doc: response.ref });
      expect(structured(reply, ListDocVersionsToolOutput)).toMatchObject({ items: [], current: null, nextCursor: null });
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] an undo version whose session does not exist has no origin', async () => {
    const doc = await newDoc('A.');
    await applied(doc, 'A.\n\nB.', { actorId: world.fx.actorId });
    await applied(doc, 'A.', { actorId: world.fx.actorId, kind: 'undo', undoneSession: randomUUID() });
    const mcp = await reader();
    try {
      const [undo] = structured(await mcp.call('list_doc_versions', { doc: doc.ref }), ListDocVersionsToolOutput).items;
      expect(undo).toMatchObject({ via: 'undo', origin: { kind: 'none' } });
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:version-reads-over-http] the agent has the two reads and no tool to restore a version', async () => {
    const mcp = await reader();
    try {
      const { tools } = await mcp.client.listTools();
      const names = tools.map((tool) => tool.name);
      expect(names.filter((name) => name.includes('version'))).toEqual(['list_doc_versions', 'get_doc_version']);
      expect(names.filter((name) => name.includes('restore'))).toEqual(['restore_doc', 'restore_doc_from_trash']);
      for (const name of ['list_doc_versions', 'get_doc_version']) expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
    } finally {
      await mcp.close();
    }
  });
});
