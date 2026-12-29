import type { ChatCitation } from '@physalis/contracts';
import { attachments, chatConversations, chatMessages, files, items, refCounters, spaces } from '@physalis/db';
import {
  createAttachment,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  domainErrorOf,
  insertChatMessage,
  insertFileRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StartedChatTurn, StartFirstChatTurnInput } from '../domain/chat.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the first question');
});

const key = () => randomUUID();
const CLOUD = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
const LOCAL = { providerKind: 'local', provider: 'ollama', model: 'local-model' } as const;
const taken = { kind: 'validation', issues: [{ path: ['messageId'], code: 'message_id_taken' }] };
let refNumber = 5000;

function firstInput(text: string, extra: Partial<StartFirstChatTurnInput> = {}): StartFirstChatTurnInput {
  return { messageId: randomUUID(), text, context: [], ...CLOUD, ...extra };
}

async function startedFirst(input: StartFirstChatTurnInput, ctx: { workspaceId: string; actorId: string } = fx.ctx): Promise<StartedChatTurn> {
  const result = await core.startFirstChatTurn(ctx, input);
  if (result.kind !== 'started') throw new Error('the turn should start');
  return result;
}

async function chatFootprint(workspaceId: string) {
  const [counter] = await testDb.db
    .select({ next: refCounters.nextNumber })
    .from(refCounters)
    .where(and(eq(refCounters.workspaceId, workspaceId), eq(refCounters.prefix, 'CHAT')));
  return {
    items: await testDb.db.$count(items, and(eq(items.workspaceId, workspaceId), eq(items.type, 'chat'))),
    conversations: await testDb.db.$count(chatConversations, eq(chatConversations.workspaceId, workspaceId)),
    messages: await testDb.db.$count(chatMessages, eq(chatMessages.workspaceId, workspaceId)),
    nextRef: counter?.next ?? null,
  };
}

async function otherPerson() {
  const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
  return { workspaceId: fx.workspaceId, actorId: actor.id };
}

describe('the first question creates the conversation', () => {
  it('[core:chat-first-turn] creates the conversation with the title of the question, the question (seq 1), the streaming answer and the selection; returns the turn', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Supplier contract' });
    const input = firstInput('  When does the supplier contract we signed in October expire?  ', { context: [{ kind: 'task', id: task.id }] });
    const turn = await startedFirst(input);
    expect(turn).toMatchObject({
      kind: 'started',
      question: 'When does the supplier contract we signed in October expire?',
      history: [],
      userMessage: { id: input.messageId, role: 'user', markdown: 'When does the supplier contract we signed in October expire?' },
    });
    expect(turn.userMessage.context).toEqual([{ kind: 'task', id: task.id, label: 'Supplier contract', hint: task.ref }]);
    expect(turn.contextSources.map((source) => source.id)).toEqual([task.id]);

    const [item] = await testDb.db.select({ type: items.type, ref: items.ref, title: items.title, author: items.authorActorId }).from(items).where(eq(items.id, turn.conversationId));
    expect(item).toMatchObject({ type: 'chat', title: 'When does the supplier contract we signed in…', author: fx.actorId });
    expect(item?.ref).toMatch(/^CHAT-[1-9]\d*$/);
    const rows = await testDb.db
      .select({ id: chatMessages.id, seq: chatMessages.seq, role: chatMessages.role, status: chatMessages.status, provider: chatMessages.provider })
      .from(chatMessages)
      .where(eq(chatMessages.conversationItemId, turn.conversationId))
      .orderBy(chatMessages.seq);
    expect(rows).toEqual([
      { id: input.messageId, seq: 1, role: 'user', status: null, provider: null },
      { id: turn.assistantMessageId, seq: 2, role: 'assistant', status: 'streaming', provider: 'openai' },
    ]);
    const [conversation] = await testDb.db.select().from(chatConversations).where(eq(chatConversations.itemId, turn.conversationId));
    expect(conversation).toMatchObject({ provider: 'openai', model: 'cloud-model' });
    expect(conversation?.lastMessageAt).not.toBeNull();
    const read = await core.getConversation(fx.ctx, turn.conversationId, {});
    expect(read).toMatchObject({ title: 'When does the supplier contract we signed in…', selection: { provider: 'openai', model: 'cloud-model' }, earlierCursor: null });
    expect((await core.listConversations(fx.ctx, {})).items.map((summary) => summary.id)).toEqual([turn.conversationId]);
    const finished = await core.finishChatTurn(fx.ctx, turn.conversationId, turn.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'In March.' }], usageId: null, traceId: null, errorCode: null });
    expect(finished).toMatchObject({ changed: true, message: { status: 'done', markdown: 'In March.' } });
    expect(await domainErrorOf(core.startFirstChatTurn({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, firstInput('Oi')))).toEqual({ kind: 'forbidden' });
  });

  it('[core:chat-first-turn-refused] context_not_found and ai_policy_local_only leave no chat item, conversation, message or ref number', async () => {
    await startedFirst(firstInput('A conversation before, for the counter to exist'));
    const before = await chatFootprint(fx.workspaceId);
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, firstInput('Summarize', { context: [{ kind: 'doc', id: randomUUID() }] })))).toEqual({
      kind: 'validation',
      issues: [{ path: ['context', 0], code: 'context_not_found' }],
    });
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(and(eq(spaces.workspaceId, fx.workspaceId), eq(spaces.id, fx.spaceId)));
    const secret = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'local Secret' });
    const afterTask = await chatFootprint(fx.workspaceId);
    const local = firstInput('Summarize the secret', { context: [{ kind: 'task', id: secret.id }] });
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, local))).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
    expect(await chatFootprint(fx.workspaceId)).toEqual(afterTask);
    expect(afterTask).toEqual(before);
    const turn = await startedFirst({ ...local, ...LOCAL });
    expect(turn.contextSources.map((source) => source.localOnly)).toEqual([true]);
    expect(await chatFootprint(fx.workspaceId)).toMatchObject({ items: before.items + 1, nextRef: (before.nextRef ?? 0) + 1 });
  });

  it('[core:chat-idempotent-first-turn] the same messageId and request gives a replay without a new row; any other use of the id is message_id_taken, without saying where', async () => {
    const input = firstInput('What is the deadline?');
    const turn = await startedFirst(input);
    const running = await core.startFirstChatTurn(fx.ctx, input);
    expect(running).toMatchObject({ kind: 'replay', conversationId: turn.conversationId, userMessage: { id: input.messageId }, answer: { id: turn.assistantMessageId, status: 'streaming' } });
    await core.finishChatTurn(fx.ctx, turn.conversationId, turn.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Friday.' }], usageId: null, traceId: null, errorCode: null });
    const before = await chatFootprint(fx.workspaceId);
    expect(await core.startFirstChatTurn(fx.ctx, input)).toMatchObject({ kind: 'replay', conversationId: turn.conversationId, answer: { id: turn.assistantMessageId, status: 'done', markdown: 'Friday.' } });
    const next = await core.startChatTurn(fx.ctx, turn.conversationId, { kind: 'send', messageId: randomUUID(), text: 'And then?', context: [], ...CLOUD });
    if (next.kind !== 'started') throw new Error('the turn should start');
    expect(await core.startFirstChatTurn(fx.ctx, input)).toMatchObject({ kind: 'replay', answer: { id: turn.assistantMessageId } });
    const grown = await chatFootprint(fx.workspaceId);
    expect(grown).toEqual({ ...before, messages: before.messages + 2 });

    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, { ...input, text: 'Another question' }))).toEqual(taken);
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'With context' });
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, { ...input, context: [{ kind: 'task', id: task.id }] }))).toEqual(taken);
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, firstInput('What is the deadline?', { messageId: turn.assistantMessageId })))).toEqual(taken);
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, firstInput('And then?', { messageId: next.userMessage.id })))).toEqual(taken);
    const elsewhere = (await core.createConversation(fx.ctx, {}, key())).response.id;
    const separate = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: elsewhere, authorActorId: fx.actorId, seq: 1, parts: [{ type: 'text', text: 'What is the deadline?' }, { type: 'context', items: [] }] });
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: elsewhere, role: 'assistant', seq: 2 });
    expect(await core.startFirstChatTurn(fx.ctx, firstInput('What is the deadline?', { messageId: separate.id }))).toMatchObject({ kind: 'replay', conversationId: elsewhere });
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, firstInput('Other', { messageId: separate.id })))).toEqual(taken);
    const other = await otherPerson();
    expect(await domainErrorOf(core.startFirstChatTurn(other, input))).toEqual(taken);
    const far = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.startFirstChatTurn(far.ctx, input))).toEqual(taken);
    await core.deleteConversation(fx.ctx, turn.conversationId, key());
    expect(await domainErrorOf(core.startFirstChatTurn(fx.ctx, input))).toEqual(taken);
    expect(await chatFootprint(far.workspaceId)).toMatchObject({ items: 0, conversations: 0, messages: 0 });
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.id, input.messageId))).toBe(1);
  });

  it('[core:chat-history-no-empty] the conversation with no message is not listed and does not change the cursor, stays readable and enters with the first message; agent is forbidden', async () => {
    const older = await startedFirst(firstInput('The more old one'));
    const empty = (await core.createConversation(fx.ctx, {}, key())).response.id;
    const newer = await startedFirst(firstInput('The more new one'));
    const listed = await core.listConversations(fx.ctx, {});
    expect(listed.items.map((summary) => summary.id)).toEqual([newer.conversationId, older.conversationId]);
    expect(listed.nextCursor).toBeNull();
    const one = await core.listConversations(fx.ctx, { limit: 1 });
    expect(one.items.map((summary) => summary.id)).toEqual([newer.conversationId]);
    const two = await core.listConversations(fx.ctx, { limit: 1, cursor: one.nextCursor });
    expect(two.items.map((summary) => summary.id)).toEqual([older.conversationId]);
    expect(two.nextCursor).toBeNull();
    expect(await core.listConversations(fx.ctx, { limit: 2 })).toMatchObject({ nextCursor: null });
    expect(await core.getConversation(fx.ctx, empty, {})).toMatchObject({ id: empty, messages: [] });
    const turn = await core.startChatTurn(fx.ctx, empty, { kind: 'send', messageId: randomUUID(), text: 'Now yes', context: [], ...CLOUD });
    expect(turn.kind).toBe('started');
    expect((await core.listConversations(fx.ctx, {})).items.map((summary) => summary.id)).toEqual([empty, newer.conversationId, older.conversationId]);
    expect(await domainErrorOf(core.listConversations({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('file citation with the id', () => {
  async function readyFile(title: string) {
    const { item } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title, ref: `FILE-${String((refNumber += 1))}` });
    await testDb.db.execute(sql`update files set state = 'available', size_bytes = 10, sha256 = ${'b'.repeat(64)}, available_at = now() where item_id = ${item.id}`);
    return item;
  }

  async function answerCiting(sources: readonly { readonly ref: string; readonly fileId: string | null }[], ctx = fx.ctx) {
    const turn = await startedFirst(firstInput('Where is the contract?'), ctx);
    const citations: ChatCitation[] = sources.map((source, index) => ({ n: index + 1, kind: 'file', ref: source.ref, title: 'contract.pdf', revision: 1, excerpt: 'passage', where: null, fileId: source.fileId }));
    await core.finishChatTurn(ctx, turn.conversationId, turn.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Here [1].' }, { type: 'citations', items: citations }], usageId: null, traceId: null, errorCode: null });
    return turn;
  }

  async function citedFileIds(conversationId: string, ctx = fx.ctx) {
    const read = await core.getConversation(ctx, conversationId, {});
    return read.messages.flatMap((message) => (message.citations ?? []).map((citation) => citation.fileId));
  }

  it('[core:chat-citation-file-id] the stored citation of a file read carries the fileId; the one stored before (without the key) reads null', async () => {
    const file = await readyFile('contract.pdf');
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: (await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Contract' })).id, ownerItemType: 'task', fileItemId: file.id, authorActorId: fx.actorId });
    const source = await core.readChatSource(fx.ctx, file.ref, { hideLocalOnly: false, query: null });
    expect(source).toMatchObject({ kind: 'file', id: file.id, ref: file.ref });
    const turn = await answerCiting([{ ref: file.ref, fileId: source?.id ?? null }]);
    expect(await citedFileIds(turn.conversationId)).toEqual([file.id]);
    const finished = await core.finishChatTurn(fx.ctx, turn.conversationId, turn.assistantMessageId, { status: 'done', parts: [], usageId: null, traceId: null, errorCode: null });
    expect(finished.message.citations?.map((citation) => citation.fileId)).toEqual([file.id]);

    const old = (await core.createConversation(fx.ctx, {}, key())).response.id;
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: old, authorActorId: fx.actorId, seq: 1 });
    await insertChatMessage(testDb.db, {
      workspaceId: fx.workspaceId,
      conversationItemId: old,
      role: 'assistant',
      seq: 2,
      parts: [{ type: 'text', text: 'Old [1].' }, { type: 'citations', items: [{ n: 1, kind: 'file', ref: file.ref, title: 'contract.pdf', revision: 1, excerpt: 'x', where: null }] }],
    });
    expect(await citedFileIds(old)).toEqual([null]);
  });

  it('[core:chat-citation-downloadable-file] the fileId becomes null when the file was discarded, left available, or is linked to the conversation of another person', async () => {
    const kept = await readyFile('stays.pdf');
    const discarded = await readyFile('discarded.pdf');
    const pending = await readyFile('pending.pdf');
    const theirs = await readyFile('from-another.pdf');
    const turn = await answerCiting([kept, discarded, pending, theirs].map((file) => ({ ref: file.ref, fileId: file.id })));
    expect(await citedFileIds(turn.conversationId)).toEqual([kept.id, discarded.id, pending.id, theirs.id]);

    await core.discardFile(fx.ctx, discarded.id, key());
    await testDb.db.update(files).set({ state: 'pending' }).where(eq(files.itemId, pending.id));
    const other = await otherPerson();
    const otherConversation = (await core.createConversation(other, {}, key())).response.id;
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: otherConversation, ownerItemType: 'chat', fileItemId: theirs.id, authorActorId: other.actorId });
    expect(await citedFileIds(turn.conversationId)).toEqual([kept.id, null, null, null]);

    await testDb.db.update(attachments).set({ deletedAt: sql`now()` }).where(eq(attachments.ownerItemId, otherConversation));
    expect(await citedFileIds(turn.conversationId)).toEqual([kept.id, null, null, theirs.id]);
    const mineInChat = await readyFile('mine-in-chat.pdf');
    const myChat = await answerCiting([{ ref: mineInChat.ref, fileId: mineInChat.id }]);
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: myChat.conversationId, ownerItemType: 'chat', fileItemId: mineInChat.id, authorActorId: fx.actorId });
    expect(await citedFileIds(myChat.conversationId)).toEqual([mineInChat.id]);
  });
});
