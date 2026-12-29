import {
  createAttachment,
  createChatConversation,
  createCoreFixture,
  createFakeEmbeddingPort,
  createLink,
  createTaskViaCore,
  domainErrorOf,
  FAKE_PORT_DIMENSION,
  grantAgentSession,
  insertChatMessage,
  insertFileRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { expandContext, indexItem, type ContextScope } from '../../brain/index.ts';

let testDb: TestDb;
let core: ApiCore;

const key = () => `docs-readings-${randomUUID()}`;
const EVERYTHING: ContextScope = { visible: (candidates) => Promise.resolve(new Set(candidates.map((candidate) => candidate.id))) };
const SHOW = { hideLocalOnly: false };
const NOT_FOUND_DOC = { kind: 'not_found', resource: 'doc' };

const axis = (index: number): number[] => Array.from({ length: FAKE_PORT_DIMENSION }, (_, position) => (position === index ? 1 : 0));
const vectorOf = (text: string): readonly number[] | undefined => (text === 'feline' || /\bcat\b/iu.test(text) ? axis(0) : undefined);

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

interface World {
  readonly fx: CoreFixture;
  readonly searching: ApiCore;
  readonly doc: Awaited<ReturnType<ApiCore['createDoc']>>['response'];
  readonly neighbor: { readonly id: string; readonly ref: string };
  readonly alive: Awaited<ReturnType<ApiCore['createDoc']>>['response'];
  readonly agentCtx: { readonly workspaceId: string; readonly actorId: string; readonly tokenId: string };
  readonly conversationId: string;
}

async function buildWorld(name: string): Promise<World> {
  const fx = await createCoreFixture(testDb.db, name);
  const port = createFakeEmbeddingPort({ local: null, vectorOf });
  const searching = createCore(testDb.db, { queryEmbedding: () => port });
  const location = { kind: 'space', id: fx.spaceId } as const;
  const doc = (await core.createDoc(fx.ctx, { title: 'Zebra of the doc that goes away', location, contentMd: 'The house cat' }, key())).response;
  const alive = (await core.createDoc(fx.ctx, { title: 'Zebra of the doc that stays', location, contentMd: 'Another text' }, key())).response;
  await indexItem(testDb.db, fx.workspaceId, doc.id, { embedding: port });
  const neighbor = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Neighbor of the doc' });
  await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: neighbor.id, toItemId: doc.id, kind: 'related', authorActorId: fx.actorId });
  const { file } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, state: 'available', sizeBytes: 10, sha256: 'c'.repeat(64), availableAt: new Date() });
  await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: doc.id, ownerItemType: 'doc', fileItemId: file.itemId, authorActorId: fx.actorId });
  const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Chat' });
  await insertChatMessage(testDb.db, {
    workspaceId: fx.workspaceId,
    conversationItemId: item.id,
    role: 'assistant',
    parts: [
      { type: 'text', text: 'See [1].' },
      {
        type: 'citations',
        items: [
          { n: 1, kind: 'doc', ref: doc.ref, title: 'Zebra of the doc that goes away', revision: 1, excerpt: 'The house cat', where: 'Space', fileId: null },
          { n: 2, kind: 'file', ref: 'FILE-1', title: 'attachment.pdf', revision: 1, excerpt: 'Passage from the file', where: null, fileId: null },
        ],
      },
    ],
  });
  return { fx, searching, doc, neighbor, alive, agentCtx: grant.ctx, conversationId: item.id };
}

async function readsOf(world: World) {
  const { fx, searching, doc } = world;
  const visible = async (read: () => Promise<unknown>) => (await domainErrorOf(read().then(() => 'ok')).catch(() => 'ok')) === 'ok';
  const listed = (await core.listDocs(fx.ctx, {})).items.map((item) => item.id);
  const listedByToken = (await core.listDocs(world.agentCtx, {})).items.map((item) => item.id);
  const library = (await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.docs.map((node) => node.id));
  const lexical = (await searching.search(fx.ctx, { q: 'Zebra' })).items.map((item) => item.id);
  const semantic = (await searching.search(fx.ctx, { q: 'feline' })).items.map((item) => item.id);
  const context = (await expandContext(testDb.db, fx.ctx, { ref: world.neighbor.ref }, EVERYTHING)).neighbors.map((neighbor) => neighbor.node.ref);
  const chatSource = await core.readChatSource(fx.ctx, doc.ref, { ...SHOW, query: null });
  const citation = (await core.getConversation(fx.ctx, world.conversationId, {})).messages.flatMap((message) => message.citations ?? []).find((entry) => entry.ref === doc.ref);
  return {
    byRef: await visible(() => core.getDoc(fx.ctx, doc.ref)),
    byId: await visible(() => core.getDoc(fx.ctx, doc.id)),
    byToken: await visible(() => core.getDoc(world.agentCtx, doc.ref)),
    list: listed.includes(doc.id),
    listByToken: listedByToken.includes(doc.id),
    library: library.includes(doc.id),
    lexical: lexical.includes(doc.id),
    semantic: semantic.includes(doc.id),
    context: context.includes(doc.ref),
    chatSource: chatSource !== null,
    attachments: await visible(() => core.listAttachments(fx.ctx, doc.id)),
    citationTitle: citation?.title,
  };
}

const ALL_VISIBLE = {
  byRef: true,
  byId: true,
  byToken: true,
  list: true,
  listByToken: true,
  library: true,
  lexical: true,
  semantic: true,
  context: true,
  chatSource: true,
  attachments: true,
  citationTitle: 'Zebra of the doc that goes away',
};
const NONE_VISIBLE = { ...ALL_VISIBLE, byRef: false, byId: false, byToken: false, list: false, listByToken: false, library: false, lexical: false, semantic: false, context: false, chatSource: false, attachments: false };

describe('[core:doc-trash-disappears-from-reads] the archived doc and the doc in the trash disappear from every read', () => {
  it('[core:doc-trash-disappears-from-reads] the archived doc leaves every read (the chat citation keeps its title, like the archived task) and the restore brings it back', async () => {
    const world = await buildWorld('Workspace of the archived doc');
    expect(await readsOf(world)).toEqual(ALL_VISIBLE);

    await core.archiveDoc(world.fx.ctx, world.doc.id, key());
    expect(await readsOf(world)).toEqual(NONE_VISIBLE);
    expect(await domainErrorOf(core.getDoc(world.fx.ctx, world.doc.ref))).toEqual(NOT_FOUND_DOC);

    await core.restoreDoc(world.fx.ctx, world.doc.id, key());
    expect(await readsOf(world)).toEqual(ALL_VISIBLE);
  });

  it('[core:doc-trash-disappears-from-reads] the doc in the trash leaves every read, the chat citation keeps only the ref, the favorites do not show it, and the restore from the trash brings everything back', async () => {
    const world = await buildWorld('Workspace of the doc in Trash');

    await core.deleteDoc(world.fx.ctx, world.doc.id, key());
    const during = await readsOf(world);
    expect(during).toEqual({ ...NONE_VISIBLE, citationTitle: world.doc.ref });
    expect(JSON.stringify(await core.listFavorites(world.fx.ctx))).not.toContain(world.doc.id);
    expect(JSON.stringify(await core.getConversation(world.fx.ctx, world.conversationId, {}))).not.toContain('The house cat');
    const fileCitation = (await core.getConversation(world.fx.ctx, world.conversationId, {})).messages.flatMap((message) => message.citations ?? []).find((entry) => entry.kind === 'file');
    expect(fileCitation?.title).toBe('attachment.pdf');

    await core.restoreDocFromTrash(world.fx.ctx, world.doc.id, key());
    expect(await readsOf(world)).toEqual(ALL_VISIBLE);
  });
});
