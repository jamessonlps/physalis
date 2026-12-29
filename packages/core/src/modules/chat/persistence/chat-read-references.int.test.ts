import { CHAT_CONTEXT_ITEM_CHARS_MAX, DocLocation } from '@physalis/contracts';
import { links, spaces } from '@physalis/db';
import { createChatConversation, createCoreFixture, createList, createSpace, insertChatMessage, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { referencesLine } from '../domain/chat-sources.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the Brain references');
});

const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true, query: null } as const;
const LOCAL = { hideLocalOnly: false, query: null } as const;

const newTask = async (title: string) => (await core.createTask(fx.ctx, { listId: fx.listId, title }, key())).response;
const newDoc = async (title: string, contentMd = 'Text.', spaceId = fx.spaceId) =>
  (await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'space', id: spaceId }), contentMd }, key())).response;
const personLink = async (taskId: string, docId: string) => (await core.createTaskDocLink(fx.ctx, taskId, { docId }, key())).response;
const mention = (fromItemId: string, toItemId: string) =>
  testDb.db.insert(links).values({ workspaceId: fx.workspaceId, fromItemId, toItemId, kind: 'mentions', category: 'extracted', transformVersion: '1', traceId: 'a'.repeat(32), sourceRevision: 1 });
const read = (ref: string, options: { hideLocalOnly: boolean; query: null } = CLOUD) => core.readChatSource(fx.ctx, ref, options);

describe('[core:chat-read-item-references] read_item with the references of a task and a doc', () => {
  it('[core:chat-read-item-references] a task shows the references line with each origin in words, after the attachments, and the refs enter the mentions of the source', async () => {
    const task = await newTask('Review the contract');
    const linked = await newDoc('Linked Plan');
    const cited = await newDoc('Cited doc in the text');
    const citing = await newDoc('Doc that cites the task');
    const both = await newDoc('Linked and cited');
    await personLink(task.id, linked.id);
    await personLink(task.id, both.id);
    await mention(task.id, cited.id);
    await mention(task.id, both.id);
    await mention(citing.id, task.id);

    const source = await read(task.ref);

    expect(source?.body.split('\n\n').at(-1)).toBe(
      `References: ${both.ref} (Linked and cited): linked, mentioned here; ${linked.ref} (Linked Plan): linked; ${citing.ref} (Doc that cites the task): mentions this item; ${cited.ref} (Cited doc in the text): mentioned here`,
    );
    expect(source?.mentions).toEqual(expect.arrayContaining([linked.ref, cited.ref, citing.ref, both.ref]));
    expect(source?.mentions).toHaveLength(4);
    expect(source).toMatchObject({ kind: 'task', ref: task.ref, revision: 1, citable: true });
    expect(source?.body).toContain('Status: ');
  });

  it('[core:chat-read-item-references] a doc shows the tasks linked to it, the tasks and docs that cite it and the docs it cites, and no line without references', async () => {
    const doc = await newDoc('Specification');
    const task = await newTask('Linked task');
    const citingTask = await newTask('Task that cites');
    const other = await newDoc('Another doc');
    await personLink(task.id, doc.id);
    await mention(citingTask.id, doc.id);
    await mention(other.id, doc.id);
    await mention(doc.id, other.id);
    const alone = await newDoc('Alone');

    const source = await read(doc.ref);

    expect(source?.body).toContain(`References: ${task.ref} (Linked task): linked`);
    expect(source?.body).toContain(`${other.ref} (Another doc): mentioned here, mentions this item`);
    expect(source?.body).toContain(`${citingTask.ref} (Task that cites): mentions this item`);
    expect(source?.mentions).toEqual(expect.arrayContaining([task.ref, citingTask.ref, other.ref]));
    expect((await read(alone.ref))?.body).not.toContain('References');
    expect((await read((await newTask('No references')).ref))?.body).not.toContain('References');
  });

  it('[core:chat-read-item-references] only the first 20 references come, the linked ones first, and the others are not counted nor named', async () => {
    const task = await newTask('With many docs');
    const docs = [];
    for (let index = 1; index <= 25; index += 1) docs.push(await newDoc(`Doc ${String(index)}`));
    for (const doc of docs.slice(0, 22)) await mention(task.id, doc.id);
    const late = docs[24];
    await personLink(task.id, String(late?.id));

    const source = await read(task.ref);

    const line = source?.body.split('\n\n').at(-1) ?? '';
    expect(line.startsWith(`References: ${String(late?.ref)} (Doc 25): linked; `)).toBe(true);
    expect(line.split('; ')).toHaveLength(20);
    expect(source?.mentions).toHaveLength(20);
  });

  it('[core:chat-read-item-references] with a cloud model an end in a "Local only" space is not listed (and does not take a place), with a local model it is; reading the "Local only" item itself is not found for the cloud one', async () => {
    const task = await newTask('Task');
    const open = await newDoc('Doc open');
    const localSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Personal' });
    const hidden = await newDoc('Doc local only', 'Text.', localSpace.id);
    await personLink(task.id, hidden.id);
    await personLink(task.id, open.id);
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, localSpace.id));

    const cloud = await read(task.ref, CLOUD);
    const local = await read(task.ref, LOCAL);

    expect(cloud?.body).toContain(`${open.ref} (Doc open): linked`);
    expect(cloud?.body).not.toContain(hidden.ref);
    expect(cloud?.mentions).toEqual([open.ref]);
    expect(local?.body).toContain(hidden.ref);
    expect(local?.body).toContain(open.ref);
    expect(await read(hidden.ref, CLOUD)).toBeNull();
    expect((await read(hidden.ref, LOCAL))?.body).toContain(`References: ${task.ref} (Task): linked`);
  });

  it('[core:chat-read-item-references] an archived or deleted end is not listed; the first turn context and the brief sources show no references', async () => {
    const task = await newTask('Task');
    const gone = await newDoc('Deleted doc');
    const archived = await newDoc('Doc archived');
    const kept = await newDoc('Doc that stays');
    for (const doc of [gone, archived, kept]) await personLink(task.id, doc.id);
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, gone.id, key());

    const source = await read(task.ref);
    expect(source?.body).toContain(`References: ${kept.ref} (Doc that stays): linked`);
    expect(source?.body).not.toContain(gone.ref);
    expect(source?.body).not.toContain(archived.ref);

    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Context' });
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'oi' }] });
    const turn = await core.startChatTurn(fx.ctx, item.id, {
      kind: 'send',
      messageId: randomUUID(),
      text: 'Summarize the task',
      context: [
        { kind: 'task', id: task.id },
        { kind: 'doc', id: kept.id },
      ],
      providerKind: 'cloud',
      provider: 'openai',
      model: 'cloud-model',
    });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    expect(turn.contextSources[0]).toMatchObject({ kind: 'task', ref: task.ref });
    expect(turn.contextSources[0]?.body).not.toContain('References');
    expect(turn.contextSources[0]?.mentions).toEqual([]);
    expect(turn.contextSources[1]).toMatchObject({ kind: 'doc', ref: kept.ref });
    expect(turn.contextSources[1]?.body).not.toContain('References');
    expect(turn.contextSources[1]?.mentions).toEqual([]);
    const [brief, briefDoc] = await core.describeChatSources(fx.ctx, [task.ref, kept.ref], CLOUD);
    expect(brief?.body).not.toContain('References');
    expect(briefDoc?.body).not.toContain('References');
  });
});

describe('[core:chat-read-item-references] the references take room from the doc text', () => {
  it('[core:chat-read-item-references] a doc almost full: whole without references, cut with them; so the rewrite (contentMd) is refused only when the references are what cut the reading, while edits still work', async () => {
    const answer = await (async () => {
      const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Rewrite' });
      await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'rewrite' }] });
      const streaming = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
      return { conversationId: item.id, messageId: streaming.id };
    })();
    const rewrite = (seq: number, ref: string) =>
      core.applyChatDocEdit(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, { ref, contentMd: 'Rewritten.' }, { hideLocalOnly: true });
    const edit = (seq: number, ref: string) =>
      core.applyChatDocEdit(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, { ref, edits: [{ oldText: 'Beginning.', newText: 'Start.' }] }, { hideLocalOnly: true });
    const task = await newTask('Task that links');
    const full = `Beginning. ${'p'.repeat(CHAT_CONTEXT_ITEM_CHARS_MAX - 2 - 'Beginning. '.length)}`;
    const plain = await newDoc('Full, no references', full);
    const withReference = await newDoc('Full, with reference', full);
    await personLink(task.id, withReference.id);

    const plainSource = await read(plain.ref);
    const referencedSource = await read(withReference.ref);
    expect(plainSource?.body).toBe(full);
    expect(referencedSource?.body.endsWith(referencesLine([{ ref: task.ref, title: 'Task that links', origins: ['linked'] }]))).toBe(true);
    expect(referencedSource?.body.length).toBeLessThanOrEqual(CHAT_CONTEXT_ITEM_CHARS_MAX);
    expect(referencedSource?.body.includes('…')).toBe(true);

    expect(await rewrite(1, plain.ref)).toMatchObject({ kind: 'queued', ref: plain.ref });
    expect(await rewrite(2, withReference.ref)).toEqual({ kind: 'rewrite_too_long', ref: withReference.ref });
    expect(await edit(3, withReference.ref)).toMatchObject({ kind: 'queued', ref: withReference.ref });
    const localSpace = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Local' });
    const localList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: localSpace.id })).list.id;
    const hiddenTask = (await core.createTask(fx.ctx, { listId: localList, title: 'Hidden' }, key())).response;
    const withHidden = await newDoc('Full, with hidden reference', full);
    await personLink(hiddenTask.id, withHidden.id);
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, localSpace.id));
    expect((await read(withHidden.ref))?.body).toBe(full);
    expect(await rewrite(4, withHidden.ref)).toMatchObject({ kind: 'queued', ref: withHidden.ref });
  });
});
