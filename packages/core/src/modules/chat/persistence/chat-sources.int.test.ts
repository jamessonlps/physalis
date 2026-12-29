import { CHAT_CONTEXT_ITEM_CHARS_MAX } from '@physalis/contracts';
import { chunks, lists, spaces } from '@physalis/db';
import {
  archiveTask,
  createAttachment,
  createCoreFixture,
  createFolder,
  createLink,
  createList,
  createSpace,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  domainErrorOf,
  insertChunkRow,
  insertDocRow,
  insertFileRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FILE_PENDING_NOTE } from '../domain/chat-sources.ts';
import type { StartedChatTurn } from '../domain/chat.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the chat sources');
});

const key = () => randomUUID();
let refNumber = 1000;
const nextRef = (prefix: 'FILE' | 'DOC') => `${prefix}-${String((refNumber += 1))}`;
const CLOUD = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
const LOCAL = { providerKind: 'local', provider: 'ollama', model: 'local-model' } as const;
const HIDE = { hideLocalOnly: true };
const SHOW = { hideLocalOnly: false };

function task(title: string, extra: { descriptionMd?: string; listId?: string; dueDate?: string; priority?: 'urgent' | 'high' | 'normal' } = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...extra });
}

async function readyFile(title: string) {
  const { item } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title, ref: nextRef('FILE') });
  await testDb.db.execute(sql`update files set state = 'available', size_bytes = 10, sha256 = ${'b'.repeat(64)}, available_at = now() where item_id = ${item.id}`);
  return item;
}

function attach(ownerItemId: string, ownerItemType: 'task' | 'doc' | 'chat', fileItemId: string) {
  return createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId, ownerItemType, fileItemId, authorActorId: fx.actorId });
}

async function fileChunk(itemId: string, ordinal: number, body: string, extra: { generation?: number; extraction?: string; revision?: number } = {}) {
  const chunk = await insertChunkRow(testDb.db, {
    workspaceId: fx.workspaceId,
    itemId,
    ordinal,
    generation: extra.generation ?? 1,
    sourceRevision: extra.revision ?? 1,
    text: body === '' ? 'File' : `File\n\n${body}`,
    metadata: extra.extraction === undefined ? {} : { extraction: extra.extraction },
  });
  await testDb.db.execute(sql`update chunks set tsv = to_tsvector('physalis_pt'::regconfig, ${body}) where id = ${chunk.id}`);
  return chunk;
}

async function makeLocalOnly(spaceId: string) {
  await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(and(eq(spaces.workspaceId, fx.workspaceId), eq(spaces.id, spaceId)));
}

async function localSpace() {
  const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Personal' });
  await makeLocalOnly(space.id);
  const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id, name: 'Journal' });
  return { spaceId: space.id, listId: list.id };
}

async function conversation(): Promise<string> {
  return (await core.createConversation(fx.ctx, {}, key())).response.id;
}

async function start(conversationId: string, context: { kind: 'task' | 'list' | 'doc' | 'file'; id: string }[], text = 'Summarize the context', kind: typeof CLOUD | typeof LOCAL = CLOUD): Promise<StartedChatTurn> {
  const result = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text, context, ...kind });
  if (result.kind !== 'started') throw new Error('the turn should start');
  return result;
}

describe('context of the question', () => {
  it('[core:chat-context-and-files] resolves task, doc, list and file as sources, with the fields, the path and the attachments', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Projects' });
    const { list: inFolder } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id, name: 'Launch' });
    const target = await task('Supplier contract', { descriptionMd: '**Sign** by Friday.', listId: inFolder.id, dueDate: '2026-10-27', priority: 'high' });
    await task('Review budget', { listId: inFolder.id });
    const pdf = await readyFile('contract.pdf');
    await attach(target.id, 'task', pdf.id);
    await fileChunk(pdf.id, 0, 'Penalty clause for delay.');
    await fileChunk(pdf.id, 1, 'Jurisdiction clause.');
    const doc = await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('DOC'), spaceId: fx.spaceId, title: 'Minutes', projectionMd: '# Minutes\n\nWe decided the deadline.' });
    const folderDoc = await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('DOC'), folderId: folder.id, title: 'Plan' });

    const id = await conversation();
    const turn = await start(id, [
      { kind: 'task', id: target.id },
      { kind: 'doc', id: doc.item.id },
      { kind: 'list', id: inFolder.id },
      { kind: 'file', id: pdf.id },
      { kind: 'doc', id: folderDoc.item.id },
    ], 'What is the penalty for delay?');
    const [taskSource, docSource, listSource, fileSource, planSource] = turn.contextSources;
    expect(taskSource).toMatchObject({ kind: 'task', ref: target.ref, title: 'Supplier contract', citable: true, localOnly: false, mentions: [pdf.ref] });
    expect(taskSource?.where).toContain('Projects › Launch');
    expect(taskSource?.body).toContain('Priority: high');
    expect(taskSource?.body).toContain('Due date: Oct 27, 2026');
    expect(taskSource?.body).toContain('Description:\n**Sign** by Friday.');
    expect(taskSource?.body).toContain(`Attachments: ${pdf.ref} (contract.pdf)`);
    expect(taskSource?.excerpt).toBe('Sign by Friday.');
    expect(docSource).toMatchObject({ kind: 'doc', ref: doc.item.ref, title: 'Minutes', citable: true });
    expect(docSource?.body).toContain('We decided the deadline.');
    expect(planSource).toMatchObject({ kind: 'doc', title: 'Plan' });
    expect(listSource).toMatchObject({ kind: 'list', ref: null, citable: false });
    expect(listSource?.body).toContain('Supplier contract');
    expect(listSource?.body).toContain('Review budget');
    expect(fileSource).toMatchObject({ kind: 'file', ref: pdf.ref, where: `Attachment of ${target.ref}`, citable: true });
    expect(fileSource?.body).toBe('Penalty clause for delay.\n\nJurisdiction clause.');
    expect(turn.userMessage.context?.map((item) => [item.kind, item.hint])).toEqual([
      ['task', target.ref],
      ['doc', doc.item.ref],
      ['list', listSource?.where],
      ['file', pdf.ref],
      ['doc', folderDoc.item.ref],
    ]);
  });

  it('[core:chat-context-and-files] what does not exist, is deleted or is archived is context_not_found at the index', async () => {
    const id = await conversation();
    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    const removed = await task('Deleted one');
    await deleteTask(testDb.db, removed.id);
    const ok = await task('Visible');
    const expectMissing = async (context: { kind: 'task' | 'list' | 'doc' | 'file'; id: string }[], index: number) => {
      expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'send', messageId: randomUUID(), text: 'x', context, ...CLOUD }))).toEqual({
        kind: 'validation',
        issues: [{ path: ['context', index], code: 'context_not_found' }],
      });
    };
    await expectMissing([{ kind: 'task', id: ok.id }, { kind: 'task', id: archived.id }], 1);
    await expectMissing([{ kind: 'task', id: removed.id }], 0);
    await expectMissing([{ kind: 'doc', id: ok.id }], 0);
    await expectMissing([{ kind: 'list', id: randomUUID() }], 0);
    const pending = (await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('FILE') })).item;
    await attach(ok.id, 'task', pending.id);
    await expectMissing([{ kind: 'file', id: pending.id }], 0);
    const loose = await readyFile('loose.pdf');
    await expectMissing([{ kind: 'file', id: loose.id }], 0);
  });

  it('[core:chat-context-and-files] a file of the conversation only for the author; with no text yet, or with no text, the warning goes out and it is not cited', async () => {
    const id = await conversation();
    const other = (await createUserActor(testDb.db, { workspaceId: fx.workspaceId })).actor;
    const otherCtx = { workspaceId: fx.workspaceId, actorId: other.id };
    const fresh = await readyFile('notes.txt');
    await core.addAttachment(fx.ctx, id, { fileId: fresh.id }, key());
    expect((await core.listAttachments(fx.ctx, id)).items.map((item) => item.file.id)).toEqual([fresh.id]);
    expect(await domainErrorOf(core.listAttachments(otherCtx, id))).toEqual({ kind: 'not_found', resource: 'task' });
    const another = await readyFile('other.txt');
    expect(await domainErrorOf(core.addAttachment(otherCtx, id, { fileId: another.id }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    const hers = (await core.createTask(otherCtx, { listId: fx.listId, title: 'Task of another person' }, key())).response.id;
    expect(await domainErrorOf(core.openFile(otherCtx, fresh.id))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.addAttachment(otherCtx, hers, { fileId: fresh.id }, key()))).toEqual({ kind: 'not_found', resource: 'file' });
    expect(await domainErrorOf(core.discardFile(otherCtx, fresh.id, key()))).toEqual({ kind: 'not_found', resource: 'file' });

    const scanned = await readyFile('scanned.pdf');
    await core.addAttachment(fx.ctx, id, { fileId: scanned.id }, key());
    await fileChunk(scanned.id, 0, '', { extraction: 'unsupported' });
    const empty = await readyFile('empty.pdf');
    await core.addAttachment(fx.ctx, id, { fileId: empty.id }, key());
    await fileChunk(empty.id, 0, '', { extraction: 'novelty' });

    const turn = await start(id, [
      { kind: 'file', id: fresh.id },
      { kind: 'file', id: scanned.id },
      { kind: 'file', id: empty.id },
    ]);
    expect(turn.contextSources.map((source) => [source.where, source.citable, source.body])).toEqual([
      ['Conversation attachment', false, FILE_PENDING_NOTE],
      ['Conversation attachment', false, 'No text: the file type has no text reading.'],
      ['Conversation attachment', false, 'No text: the file has no text.'],
    ]);

    expect(await core.readChatSource(otherCtx, fresh.ref, { ...SHOW, query: null })).toBeNull();
    const [link] = (await core.listAttachments(fx.ctx, id)).items;
    expect(await domainErrorOf(core.removeAttachment(otherCtx, id, String(link?.id), key()))).toEqual({ kind: 'not_found', resource: 'attachment' });
    expect((await core.removeAttachment(fx.ctx, id, String(link?.id), key())).response).toBeDefined();
  });

  it('[core:chat-context-and-files] a file with a cut-off link, from an archived owner, from another workspace or from another conversation is not read', async () => {
    const owner = await task('Owner');
    const detached = await readyFile('detached.pdf');
    const link = await attach(owner.id, 'task', detached.id);
    await testDb.db.execute(sql`update attachments set deleted_at = now() where id = ${link.id}`);
    const archivedOwner = await task('Archived one');
    const ofArchived = await readyFile('of-archived.pdf');
    await attach(archivedOwner.id, 'task', ofArchived.id);
    await archiveTask(testDb.db, archivedOwner.id);
    const other = (await createUserActor(testDb.db, { workspaceId: fx.workspaceId })).actor;
    const theirs = (await core.createConversation({ workspaceId: fx.workspaceId, actorId: other.id }, {}, key())).response.id;
    const ofTheirs = await readyFile('foreign.pdf');
    await attach(theirs, 'chat', ofTheirs.id);
    for (const file of [detached, ofArchived, ofTheirs]) {
      expect(await core.readChatSource(fx.ctx, file.ref, { ...SHOW, query: null })).toBeNull();
    }
    expect((await core.listChatContextOptions(fx.ctx, { kind: 'file', limit: 20 })).items).toEqual([]);

    const elsewhere = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = (await createTaskViaCore(testDb.db, { workspaceId: elsewhere.workspaceId, actorId: elsewhere.actorId, listId: elsewhere.listId, title: 'Unrelated' }));
    const foreignFile = (await insertFileRow(testDb.db, { workspaceId: elsewhere.workspaceId, authorActorId: elsewhere.actorId, ref: nextRef('FILE') })).item;
    await testDb.db.execute(sql`update files set state = 'available', size_bytes = 1, sha256 = ${'c'.repeat(64)}, available_at = now() where item_id = ${foreignFile.id}`);
    await createAttachment(testDb.db, { workspaceId: elsewhere.workspaceId, ownerItemId: foreign.id, ownerItemType: 'task', fileItemId: foreignFile.id, authorActorId: elsewhere.actorId });
    expect(await core.readChatSource(fx.ctx, foreignFile.ref, { ...SHOW, query: null })).toBeNull();
    const id = await conversation();
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'send', messageId: randomUUID(), text: 'x', context: [{ kind: 'file', id: foreignFile.id }, { kind: 'task', id: foreign.id }], ...CLOUD }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['context', 0], code: 'context_not_found' }],
    });
  });

  it('[core:chat-context-and-files] the excerpts of the file come from the latest generation, the closest to the question first, up to the cap', async () => {
    const owner = await task('Owner');
    const pdf = await readyFile('manual.pdf');
    await attach(owner.id, 'task', pdf.id);
    await fileChunk(pdf.id, 0, 'old version', { generation: 1 });
    const big = 'a'.repeat(CHAT_CONTEXT_ITEM_CHARS_MAX - 10);
    await fileChunk(pdf.id, 0, big, { generation: 2, revision: 2 });
    await fileChunk(pdf.id, 1, 'warranty of two years', { generation: 2, revision: 3 });
    const read = await core.readChatSource(fx.ctx, pdf.ref, { ...SHOW, query: 'warranty' });
    expect(read).toMatchObject({ kind: 'file', revision: 3, citable: true, body: 'warranty of two years' });
    const brief = await core.describeChatSources(fx.ctx, [pdf.ref], SHOW);
    expect(brief[0]?.body).toBe('warranty of two years');
    expect(await testDb.db.$count(chunks, eq(chunks.itemId, pdf.id))).toBe(3);
  });
});

describe('sources of the chat tools', () => {
  it('[core:chat-context-and-files] readChatSource and describeChatSources read by ref and hide "Local only" from the cloud', async () => {
    const open = await task('Open one', { descriptionMd: 'Text of the task.' });
    const local = await localSpace();
    const secret = await task('Secret', { listId: local.listId });
    const localDoc = await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('DOC'), listId: local.listId, title: 'Journal on board' });

    const openSource = await core.readChatSource(fx.ctx, open.ref, { ...HIDE, query: null });
    expect(openSource?.ref).toBe(open.ref);
    expect(openSource?.body).toContain('Description:\nText of the task.');
    expect(await core.readChatSource(fx.ctx, secret.ref, { ...HIDE, query: null })).toBeNull();
    expect(await core.readChatSource(fx.ctx, secret.ref, { ...SHOW, query: null })).toMatchObject({ localOnly: true, spaceIds: [local.spaceId] });
    expect(await core.readChatSource(fx.ctx, 'TASK-999999', { ...SHOW, query: null })).toBeNull();
    expect(await core.readChatSource(fx.ctx, localDoc.item.ref, { ...SHOW, query: null })).toMatchObject({ kind: 'doc', localOnly: true });

    const described = await core.describeChatSources(fx.ctx, [secret.ref, open.ref, 'DOC-999999', localDoc.item.ref], HIDE);
    expect(described.map((source) => source.ref)).toEqual([open.ref]);
    expect(described[0]?.body).toContain('Status:');
    expect(described[0]?.body).not.toContain('Description:');
    expect(await core.describeChatSources(fx.ctx, [], HIDE)).toEqual([]);

    const pdf = await readyFile('personal.pdf');
    await attach(secret.id, 'task', pdf.id);
    await fileChunk(pdf.id, 0, 'personal content');
    expect(await core.readChatSource(fx.ctx, pdf.ref, { ...HIDE, query: null })).toBeNull();
    expect(await core.readChatSource(fx.ctx, pdf.ref, { ...SHOW, query: null })).toMatchObject({ localOnly: true, spaceIds: [local.spaceId] });

    expect(await domainErrorOf(core.readChatSource({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, open.ref, { ...SHOW, query: null }))).toEqual({ kind: 'forbidden' });
  });

  it('[core:chat-context-and-files] listChatTasks lists the tasks of the list as brief sources; a list that does not exist, is archived or is a hidden "Local only" one is null', async () => {
    await task('First');
    await task('Second');
    const sources = await core.listChatTasks(fx.ctx, { listId: fx.listId }, HIDE);
    expect(sources?.map((source) => source.title)).toEqual(['First', 'Second']);
    const sorted = await core.listChatTasks(fx.ctx, { listId: fx.listId, sort: 'due', filters: { q: 'Sec' } }, HIDE);
    expect(sorted?.map((source) => source.title)).toEqual(['Second']);
    expect(await core.listChatTasks(fx.ctx, { listId: randomUUID() }, HIDE)).toBeNull();
    const local = await localSpace();
    expect(await core.listChatTasks(fx.ctx, { listId: local.listId }, HIDE)).toBeNull();
    expect(await core.listChatTasks(fx.ctx, { listId: local.listId }, SHOW)).toEqual([]);
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, fx.listId));
    expect(await core.listChatTasks(fx.ctx, { listId: fx.listId }, SHOW)).toBeNull();
  });

  it('[core:chat-context-and-files] expandChatContext returns the item and the visible neighbours; what does not exist or is a hidden "Local only" one is null', async () => {
    const center = await task('Center');
    const neighbor = await task('Neighbor');
    const local = await localSpace();
    const secret = await task('Secret', { listId: local.listId });
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: center.id, toItemId: neighbor.id, authorActorId: fx.actorId });
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: center.id, toItemId: secret.id, authorActorId: fx.actorId });
    const hidden = await core.expandChatContext(fx.ctx, center.ref, 1, HIDE);
    expect(hidden?.map((source) => source.ref)).toEqual([center.ref, neighbor.ref]);
    const shown = await core.expandChatContext(fx.ctx, center.ref, 2, SHOW);
    expect(new Set(shown?.map((source) => source.ref))).toEqual(new Set([center.ref, neighbor.ref, secret.ref]));
    expect(await core.expandChatContext(fx.ctx, secret.ref, 1, HIDE)).toBeNull();
    expect(await core.expandChatContext(fx.ctx, 'TASK-999999', 1, SHOW)).toBeNull();
    const doc = await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('DOC'), spaceId: fx.spaceId, title: 'Doc' });
    expect((await core.expandChatContext(fx.ctx, doc.item.ref, 1, SHOW))?.map((source) => source.ref)).toEqual([doc.item.ref]);
    expect(await domainErrorOf(core.expandChatContext(fx.ctx, 'nothing', 1, SHOW))).toMatchObject({ kind: 'validation' });
  });

  it('[core:chat-context-and-files] the + menu lists tasks, lists, docs and readable files, ignoring accents and case, by type', async () => {
    const t = await task('Annual résumé');
    await task('Something else');
    const doc = await insertDocRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, ref: nextRef('DOC'), spaceId: fx.spaceId, title: 'Sales resume' });
    const pdf = await readyFile('résumé.pdf');
    await attach(t.id, 'task', pdf.id);
    const loose = await readyFile('resume-loose.pdf');
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Résumés' });

    const all = await core.listChatContextOptions(fx.ctx, { q: 'RESUME', limit: 20 });
    expect(all.items.map((item) => [item.kind, item.id])).toEqual([
      ['task', t.id],
      ['list', list.id],
      ['doc', doc.item.id],
      ['file', pdf.id],
    ]);
    expect(all.items.find((item) => item.kind === 'list')?.hint).not.toBeNull();
    expect(all.items.some((item) => item.id === loose.id)).toBe(false);
    expect((await core.listChatContextOptions(fx.ctx, { kind: 'doc', limit: 20 })).items.map((item) => item.id)).toEqual([doc.item.id]);
    expect((await core.listChatContextOptions(fx.ctx, { kind: 'task', limit: 1 })).items).toHaveLength(1);
    expect((await core.listChatContextOptions(fx.ctx, { q: '100%_', limit: 20 })).items).toEqual([]);
    expect(await domainErrorOf(core.listChatContextOptions({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { limit: 20 }))).toEqual({ kind: 'forbidden' });
  });
});

describe('"Local only" context with a local model', () => {
  it('[core:chat-context-and-files] the "Local only" context goes to the local model and marks the question', async () => {
    const local = await localSpace();
    const secret = await task('Secret', { listId: local.listId });
    const id = await conversation();
    const turn = await start(id, [{ kind: 'task', id: secret.id }], 'Summarize', LOCAL);
    expect(turn.contextSources[0]).toMatchObject({ localOnly: true });
    const read = await core.getConversation(fx.ctx, id, {});
    expect(read.messages[0]?.context).toEqual([{ kind: 'task', id: secret.id, label: 'Secret', hint: secret.ref }]);
  });
});
