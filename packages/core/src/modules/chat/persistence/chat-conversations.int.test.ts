import { CHAT_DEFAULT_TITLE, CHAT_FEEDBACK_REASONS, CHAT_MESSAGES_PAGE, type ChatPart } from '@physalis/contracts';
import { attachments, chatMessages, files, goldenReviewQueue, items, spaces, actors, users } from '@physalis/db';
import {
  createAttachment,
  createChatConversation,
  createCoreFixture,
  createTaskViaCore,
  createUserActor,
  createWorkspace,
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
import type { StartChatTurnInput, StartedChatTurn } from '../domain/chat.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the chat');
});

const key = () => randomUUID();
const CLOUD = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
const LOCAL = { providerKind: 'local', provider: 'ollama', model: 'local-model' } as const;
const validationOf = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

async function conversation(title?: string): Promise<string> {
  return (await core.createConversation(fx.ctx, title === undefined ? {} : { title }, key())).response.id;
}

function sendInput(text: string, extra: Partial<Extract<StartChatTurnInput, { kind: 'send' }>> = {}): StartChatTurnInput {
  return { kind: 'send', messageId: randomUUID(), text, context: [], ...CLOUD, ...extra };
}

async function started(conversationId: string, input: StartChatTurnInput): Promise<StartedChatTurn> {
  const result = await core.startChatTurn(fx.ctx, conversationId, input);
  if (result.kind !== 'started') throw new Error('the turn should start');
  return result;
}

async function answer(conversationId: string, turn: StartedChatTurn, text: string, status: 'done' | 'stopped' = 'done'): Promise<void> {
  await core.finishChatTurn(fx.ctx, conversationId, turn.assistantMessageId, { status, parts: [{ type: 'text', text }], usageId: null, traceId: null, errorCode: null });
}

async function fail(conversationId: string, turn: StartedChatTurn): Promise<void> {
  await core.finishChatTurn(fx.ctx, conversationId, turn.assistantMessageId, { status: 'failed', parts: [], usageId: null, traceId: null, errorCode: 'provider_error' });
}

async function otherPerson() {
  const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
  return { workspaceId: fx.workspaceId, actorId: actor.id };
}

const agentCtx = () => ({ workspaceId: fx.workspaceId, actorId: fx.agentActorId });

describe('chat conversations', () => {
  it('[core:chat-conversations] creates (repeating the key returns the same one), lists the most recent with the preview, reads, renames and deletes', async () => {
    const creationKey = key();
    const first = await core.createConversation(fx.ctx, {}, creationKey);
    expect(first).toMatchObject({ replayed: false, response: { title: CHAT_DEFAULT_TITLE, preview: '' } });
    expect(await core.createConversation(fx.ctx, {}, creationKey)).toEqual({ ...first, replayed: true });
    const [item] = await testDb.db.select({ ref: items.ref, type: items.type }).from(items).where(eq(items.id, first.response.id));
    expect(item?.type).toBe('chat');
    expect(item?.ref).toMatch(/^CHAT-[1-9]\d*$/);
    await core.renameConversation(fx.ctx, first.response.id, { title: 'Unmistakable zirconium' }, key());
    expect((await core.search(fx.ctx, { q: 'Unmistakable zirconium' })).items).toEqual([]);
    await core.renameConversation(fx.ctx, first.response.id, { title: CHAT_DEFAULT_TITLE }, key());
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: first.response.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'Oi' }] });

    const second = await conversation('Planning');
    const turn = await started(second, sendInput('Which tasks are due this week?'));
    await answer(second, turn, 'Two of tasks are due on Friday.');

    const page = await core.listConversations(fx.ctx, {});
    expect(page.items.map((summary) => summary.id)).toEqual([second, first.response.id]);
    expect(page.items[0]).toMatchObject({ title: 'Planning', preview: 'Two of tasks are due on Friday.' });
    expect(page.nextCursor).toBeNull();

    const one = await core.listConversations(fx.ctx, { limit: 1 });
    expect(one.items.map((summary) => summary.id)).toEqual([second]);
    expect(one.nextCursor).not.toBeNull();
    const rest = await core.listConversations(fx.ctx, { limit: 1, cursor: one.nextCursor });
    expect(rest.items.map((summary) => summary.id)).toEqual([first.response.id]);
    expect(rest.nextCursor).toBeNull();

    const read = await core.getConversation(fx.ctx, second, {});
    expect(read).toMatchObject({ id: second, title: 'Planning', selection: { provider: 'openai', model: 'cloud-model' }, earlierCursor: null });
    expect(read.messages.map((message) => [message.role, message.status, message.markdown])).toEqual([
      ['user', null, 'Which tasks are due this week?'],
      ['assistant', 'done', 'Two of tasks are due on Friday.'],
    ]);
    expect((await core.getConversation(fx.ctx, first.response.id, {})).selection).toBeNull();

    const renamed = await core.renameConversation(fx.ctx, second, { title: 'Week' }, key());
    expect(renamed.response).toMatchObject({ id: second, title: 'Week' });

    const file = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    await testDb.db.execute(sql`update files set state = 'available', size_bytes = 3, sha256 = ${'a'.repeat(64)}, available_at = now() where item_id = ${file.item.id}`);
    await createAttachment(testDb.db, { workspaceId: fx.workspaceId, ownerItemId: second, ownerItemType: 'chat', fileItemId: file.item.id, authorActorId: fx.actorId });
    expect((await core.deleteConversation(fx.ctx, second, key())).response).toEqual({ id: second });
    expect(await domainErrorOf(core.getConversation(fx.ctx, second, {}))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect((await core.listConversations(fx.ctx, {})).items.map((summary) => summary.id)).toEqual([first.response.id]);
    const [link] = await testDb.db.select({ deletedAt: attachments.deletedAt }).from(attachments).where(eq(attachments.ownerItemId, second));
    expect(link?.deletedAt).not.toBeNull();
    const [stored] = await testDb.db.select({ state: files.state }).from(files).where(eq(files.itemId, file.item.id));
    expect(stored?.state).toBe('deleted');
    expect((await core.deleteConversation(fx.ctx, first.response.id, key())).response.id).toBe(first.response.id);
  });

  it('[core:chat-conversations] only the author sees and changes: another person and another workspace get not_found, and the agent is forbidden', async () => {
    const mine = await conversation();
    const other = await otherPerson();
    const elsewhere = await createWorkspace(testDb.db, { name: 'Another workspace' });
    const { actor: stranger } = await createUserActor(testDb.db, { workspaceId: elsewhere.id });
    const strangerCtx = { workspaceId: elsewhere.id, actorId: stranger.id };
    const notFound = { kind: 'not_found', resource: 'conversation' };

    expect((await core.listConversations(other, {})).items).toEqual([]);
    expect(await domainErrorOf(core.getConversation(other, mine, {}))).toEqual(notFound);
    expect(await domainErrorOf(core.renameConversation(other, mine, { title: 'Mine' }, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.deleteConversation(other, mine, key()))).toEqual(notFound);
    expect(await domainErrorOf(core.startChatTurn(other, mine, sendInput('Oi')))).toEqual(notFound);
    expect(await domainErrorOf(core.getConversation(strangerCtx, mine, {}))).toEqual(notFound);
    expect(await domainErrorOf(core.getConversation(fx.ctx, randomUUID(), {}))).toEqual(notFound);
    expect(await domainErrorOf(core.getConversation(fx.ctx, 'CHAT-1', {}))).toMatchObject({ kind: 'validation' });

    const forbidden = { kind: 'forbidden' };
    expect(await domainErrorOf(core.listConversations(agentCtx(), {}))).toEqual(forbidden);
    expect(await domainErrorOf(core.createConversation(agentCtx(), {}, key()))).toEqual(forbidden);
    expect(await domainErrorOf(core.getConversation(agentCtx(), mine, {}))).toEqual(forbidden);
    expect(await domainErrorOf(core.startChatTurn(agentCtx(), mine, sendInput('Oi')))).toEqual(forbidden);
    expect(await domainErrorOf(core.finishChatTurn(agentCtx(), mine, randomUUID(), { status: 'done', parts: [], usageId: null, traceId: null, errorCode: null }))).toEqual(
      forbidden,
    );
  });

  it('[core:chat-conversations] reads the last 100 messages and pages the earlier ones by cursor', async () => {
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId });
    const total = CHAT_MESSAGES_PAGE + 3;
    for (let seq = 1; seq <= total; seq += 1) {
      await insertChatMessage(testDb.db, {
        workspaceId: fx.workspaceId,
        conversationItemId: item.id,
        seq,
        ...(seq % 2 === 1 ? { authorActorId: fx.actorId } : { role: 'assistant' }),
        parts: [{ type: 'text', text: `message ${String(seq)}` }],
      });
    }
    const latest = await core.getConversation(fx.ctx, item.id, {});
    expect(latest.messages).toHaveLength(CHAT_MESSAGES_PAGE);
    expect(latest.messages[0]?.markdown).toBe('message 4');
    expect(latest.earlierCursor).not.toBeNull();
    const earlier = await core.getConversation(fx.ctx, item.id, { before: latest.earlierCursor });
    expect(earlier.messages.map((message) => message.markdown)).toEqual(['message 1', 'message 2', 'message 3']);
    expect(earlier.earlierCursor).toBeNull();
  });
});

describe('chat turn', () => {
  it('[core:chat-turn-order] writes question and answer with consecutive seq, gives the title on the first question and passes the history', async () => {
    const id = await conversation();
    const first = await started(id, sendInput('How is the launch project for version 2 of the app going?'));
    expect(first.history).toEqual([]);
    expect(first.question).toBe('How is the launch project for version 2 of the app going?');
    expect(first.userMessage).toMatchObject({ role: 'user', markdown: first.question, context: [] });
    await answer(id, first, 'It is on track.');
    const read = await core.getConversation(fx.ctx, id, {});
    expect(read.title).toBe('How is the launch project for version 2 of the…');

    const second = await started(id, sendInput('And the deadline?'));
    expect(second.history).toEqual([
      { role: 'user', text: first.question },
      { role: 'assistant', text: 'It is on track.' },
    ]);
    await answer(id, second, 'Friday.');
    const rows = await testDb.db
      .select({ seq: chatMessages.seq, role: chatMessages.role })
      .from(chatMessages)
      .where(eq(chatMessages.conversationItemId, id))
      .orderBy(chatMessages.seq);
    expect(rows).toEqual([
      { seq: 1, role: 'user' },
      { seq: 2, role: 'assistant' },
      { seq: 3, role: 'user' },
      { seq: 4, role: 'assistant' },
    ]);
    expect((await core.getConversation(fx.ctx, id, {})).title).toBe('How is the launch project for version 2 of the…');
    const named = await conversation('Given Name');
    await started(named, sendInput('First question'));
    expect((await core.getConversation(fx.ctx, named, {})).title).toBe('Given Name');
  });

  it('[core:chat-turn-order] two sends at the same time land in consecutive seq, and the first answer closes as interrupted', async () => {
    const id = await conversation();
    const [a, b] = await Promise.all([started(id, sendInput('First, simultaneous')), started(id, sendInput('Second, simultaneous'))]);
    const rows = await testDb.db
      .select({ id: chatMessages.id, seq: chatMessages.seq, status: chatMessages.status })
      .from(chatMessages)
      .where(eq(chatMessages.conversationItemId, id))
      .orderBy(chatMessages.seq);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4]);
    expect(rows.filter((row) => row.status === 'streaming')).toHaveLength(1);
    expect(rows.filter((row) => row.status === 'failed')).toHaveLength(1);
    expect(new Set([a.assistantMessageId, b.assistantMessageId])).toEqual(new Set(rows.filter((row) => row.status !== null).map((row) => row.id)));
  });

  it('[core:chat-turn-order] the answer left running closes as interrupted in the next turn, and finishing only changes the one running', async () => {
    const id = await conversation();
    const lost = await started(id, sendInput('Question left without an answer'));
    const next = await started(id, sendInput('Another question'));
    const read = await core.getConversation(fx.ctx, id, {});
    expect(read.messages.map((message) => [message.role, message.status, message.errorCode])).toEqual([
      ['user', null, undefined],
      ['assistant', 'failed', 'interrupted'],
      ['user', null, undefined],
      ['assistant', 'streaming', undefined],
    ]);
    expect(next.history).toEqual([{ role: 'user', text: 'Question left without an answer' }]);

    const late = await core.finishChatTurn(fx.ctx, id, lost.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'late' }], usageId: null, traceId: null, errorCode: null });
    expect(late.changed).toBe(false);
    expect(late.message).toMatchObject({ status: 'failed', errorCode: 'interrupted' });

    const traceId = 'ab'.repeat(16);
    const parts: ChatPart[] = [
      { type: 'tool_call', call: { id: 'c1', kind: 'search', label: 'Searched tasks and docs', status: 'done', resultCount: 1 } },
      { type: 'text', text: 'Partial Answer' },
    ];
    const done = await core.finishChatTurn(fx.ctx, id, next.assistantMessageId, { status: 'stopped', parts, usageId: null, traceId, errorCode: null });
    expect(done).toMatchObject({ changed: true, message: { status: 'stopped', markdown: 'Partial Answer', toolCalls: [{ id: 'c1' }] } });
    const [row] = await testDb.db.select({ traceId: chatMessages.traceId }).from(chatMessages).where(eq(chatMessages.id, next.assistantMessageId));
    expect(row?.traceId).toBe(traceId);
    expect((await core.finishChatTurn(fx.ctx, id, next.assistantMessageId, { status: 'done', parts, usageId: null, traceId, errorCode: null })).changed).toBe(false);
    expect(await domainErrorOf(core.finishChatTurn(fx.ctx, id, next.userMessage.id, { status: 'done', parts, usageId: null, traceId, errorCode: null }))).toEqual({
      kind: 'not_found',
      resource: 'chat_message',
    });
  });

  it('[core:chat-turn-order] retrying only after a failure, with the same context and the chosen model', async () => {
    const id = await conversation();
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId: randomUUID(), ...CLOUD }))).toEqual(validationOf(['answerId'], 'nothing_to_retry'));
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Supplier contract' });
    const turn = await started(id, sendInput('Summarize this task', { context: [{ kind: 'task', id: task.id }] }));
    await fail(id, turn);
    const failed = await core.getConversation(fx.ctx, id, {});
    expect(failed.messages[1]).toMatchObject({ status: 'failed', errorCode: 'provider_error' });

    const answerId = randomUUID();
    const retry = await started(id, { kind: 'retry', answerId, ...LOCAL });
    expect(retry).toMatchObject({ assistantMessageId: answerId, question: 'Summarize this task', userMessage: { id: turn.userMessage.id } });
    expect(retry.contextSources.map((source) => source.ref)).toEqual([task.ref]);
    expect(retry.history).toEqual([]);
    expect((await core.getConversation(fx.ctx, id, {})).selection).toEqual({ provider: 'ollama', model: 'local-model' });
    await answer(id, retry, 'Summary.');
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId: randomUUID(), ...LOCAL }))).toEqual(validationOf(['answerId'], 'nothing_to_retry'));
  });
});

describe('turn idempotency', () => {
  it('[core:chat-idempotent-message] the same messageId with the same question returns the stored pair; another request with the id is message_id_taken', async () => {
    const id = await conversation();
    const messageId = randomUUID();
    const input = sendInput('How much is left?', { messageId });
    const turn = await started(id, input);
    const running = await core.startChatTurn(fx.ctx, id, input);
    expect(running).toMatchObject({ kind: 'replay', userMessage: { id: turn.userMessage.id }, answer: { id: turn.assistantMessageId, status: 'streaming' } });
    await answer(id, turn, 'Almost there.');
    const replay = await core.startChatTurn(fx.ctx, id, input);
    expect(replay).toMatchObject({ kind: 'replay', conversationId: id, answer: { id: turn.assistantMessageId, status: 'done', markdown: 'Almost there.' } });
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.conversationItemId, id))).toBe(2);

    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, sendInput('Another question', { messageId })))).toEqual(validationOf(['messageId'], 'message_id_taken'));
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, sendInput('x', { messageId: turn.assistantMessageId })))).toEqual(validationOf(['messageId'], 'message_id_taken'));
    const elsewhere = await conversation();
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, elsewhere, input))).toEqual(validationOf(['messageId'], 'message_id_taken'));
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.conversationItemId, elsewhere))).toBe(0);
    const far = await createCoreFixture(testDb.db, 'Another workspace of the chat');
    const farConversation = (await core.createConversation(far.ctx, {}, key())).response.id;
    expect(await domainErrorOf(core.startChatTurn(far.ctx, farConversation, input))).toEqual(validationOf(['messageId'], 'message_id_taken'));
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.workspaceId, far.workspaceId))).toBe(0);

    const next = await started(id, sendInput('Question next in line'));
    await answer(id, next, 'The next Answer.');
    expect(await core.startChatTurn(fx.ctx, id, input)).toMatchObject({ kind: 'replay', answer: { id: turn.assistantMessageId, markdown: 'Almost there.' } });
  });

  it('[core:chat-turn-order] the conversation renamed back to the default title does not get a title again after the first question', async () => {
    const id = await conversation();
    await answer(id, await started(id, sendInput('First question')), 'Ok.');
    await core.renameConversation(fx.ctx, id, { title: 'New conversation' }, key());
    await answer(id, await started(id, sendInput('Second question')), 'Ok.');
    expect((await core.getConversation(fx.ctx, id, {})).title).toBe('New conversation');
  });

  it('[core:chat-idempotent-message] the same answerId with the same model is a repetition; with another model, or a question id, it is message_id_taken', async () => {
    const id = await conversation();
    const turn = await started(id, sendInput('Question'));
    await fail(id, turn);
    const answerId = randomUUID();
    const retry = await started(id, { kind: 'retry', answerId, ...CLOUD });
    await answer(id, retry, 'It went through now.');
    expect(await core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId, ...CLOUD })).toMatchObject({
      kind: 'replay',
      userMessage: { id: turn.userMessage.id },
      answer: { id: answerId, markdown: 'It went through now.' },
    });
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId, ...LOCAL }))).toEqual(validationOf(['answerId'], 'message_id_taken'));
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId, ...CLOUD, model: 'other-model' }))).toEqual(
      validationOf(['answerId'], 'message_id_taken'),
    );
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId: turn.userMessage.id, ...CLOUD }))).toEqual(
      validationOf(['answerId'], 'message_id_taken'),
    );
    const other = await conversation();
    const otherTurn = await started(other, sendInput('Over there'));
    await fail(other, otherTurn);
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, other, { kind: 'retry', answerId, ...CLOUD }))).toEqual(validationOf(['answerId'], 'message_id_taken'));
    const far = await createCoreFixture(testDb.db, 'Another workspace of the chat');
    const farConversation = (await core.createConversation(far.ctx, {}, key())).response.id;
    const farTurn = await core.startChatTurn(far.ctx, farConversation, sendInput('Far away'));
    if (farTurn.kind !== 'started') throw new Error('the turn should start');
    await core.finishChatTurn(far.ctx, farConversation, farTurn.assistantMessageId, { status: 'failed', parts: [], usageId: null, traceId: null, errorCode: 'provider_error' });
    expect(await domainErrorOf(core.startChatTurn(far.ctx, farConversation, { kind: 'retry', answerId, ...CLOUD }))).toEqual(validationOf(['answerId'], 'message_id_taken'));
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.workspaceId, far.workspaceId))).toBe(2);
  });
});

describe('turn check', () => {
  it('[core:chat-turn-order] checking applies the start rules without writing anything, with the running response counting as stopped', async () => {
    const id = await conversation();
    const messageId = randomUUID();
    const input = sendInput('Question that is running', { messageId });
    const running = await started(id, input);
    const snapshot = async () =>
      testDb.db
        .select({ id: chatMessages.id, status: chatMessages.status, errorCode: chatMessages.errorCode })
        .from(chatMessages)
        .where(eq(chatMessages.conversationItemId, id))
        .orderBy(chatMessages.seq);
    const before = await snapshot();
    const titleBefore = (await core.getConversation(fx.ctx, id, {})).title;

    expect(await core.checkChatTurn(fx.ctx, id, sendInput('A new Question'), running.assistantMessageId)).toBe('start');
    expect(await core.checkChatTurn(fx.ctx, id, input, running.assistantMessageId)).toBe('replay');
    expect(await domainErrorOf(core.checkChatTurn(fx.ctx, id, { kind: 'retry', answerId: randomUUID(), ...CLOUD }, running.assistantMessageId))).toEqual(
      validationOf(['answerId'], 'nothing_to_retry'),
    );
    expect(await core.checkChatTurn(fx.ctx, id, { kind: 'retry', answerId: randomUUID(), ...CLOUD }, randomUUID())).toBe('start');
    expect(await domainErrorOf(core.checkChatTurn(fx.ctx, id, sendInput('With context', { context: [{ kind: 'task', id: randomUUID() }] }), running.assistantMessageId))).toEqual(
      validationOf(['context', 0], 'context_not_found'),
    );
    const elsewhere = await conversation();
    const used = await started(elsewhere, sendInput('Over there'));
    expect(await domainErrorOf(core.checkChatTurn(fx.ctx, id, sendInput('Other', { messageId: used.userMessage.id }), running.assistantMessageId))).toEqual(
      validationOf(['messageId'], 'message_id_taken'),
    );
    expect(
      await domainErrorOf(core.checkChatTurn(fx.ctx, id, { kind: 'retry', answerId: used.assistantMessageId, ...CLOUD }, randomUUID())),
    ).toEqual(validationOf(['answerId'], 'message_id_taken'));
    expect(await domainErrorOf(core.checkChatTurn(agentCtx(), id, sendInput('Oi'), running.assistantMessageId))).toEqual({ kind: 'forbidden' });

    expect(await snapshot()).toEqual(before);
    expect(before.find((row) => row.id === running.assistantMessageId)?.status).toBe('streaming');
    expect((await core.getConversation(fx.ctx, id, {})).title).toBe(titleBefore);
  });
});

describe('rating of the responses', () => {
  async function rated() {
    const id = await conversation();
    const turn = await started(id, sendInput('Rated Question'));
    return { id, turn };
  }

  const queueOf = async (messageId: string) =>
    testDb.db
      .select({ cause: goldenReviewQueue.cause, state: goldenReviewQueue.state })
      .from(goldenReviewQueue)
      .innerJoin(sql`chat_ratings r`, sql`r.id = ${goldenReviewQueue.ratingId}`)
      .where(sql`r.message_id = ${messageId}`);

  it('[core:chat-rating-goes-to-queue] the negative one enters the pending queue with the cause, the positive one removes it, and the decided one stays', async () => {
    const { id, turn } = await rated();
    const answerId = turn.assistantMessageId;
    expect(await domainErrorOf(core.rateChatMessage(fx.ctx, id, answerId, { rating: 'up' }, key()))).toEqual(validationOf(['messageId'], 'message_not_rateable'));
    expect(await domainErrorOf(core.rateChatMessage(fx.ctx, id, turn.userMessage.id, { rating: 'up' }, key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    await answer(id, turn, 'wrong Answer.');

    const down = await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'down', reason: 'wrong_source', note: 'cited the wrong task' }, key());
    expect(down.response).toEqual({ messageId: answerId, feedback: { rating: 'down', reason: 'wrong_source', note: 'cited the wrong task' } });
    expect(await queueOf(answerId)).toEqual([{ cause: 'ranking', state: 'pending' }]);
    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'down', reason: 'not_found' }, key());
    expect(await queueOf(answerId)).toEqual([{ cause: 'search', state: 'pending' }]);
    expect((await core.getConversation(fx.ctx, id, {})).messages[1]?.feedback).toEqual({ rating: 'down', reason: 'not_found', note: null });

    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'up' }, key());
    expect(await queueOf(answerId)).toEqual([]);
    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'down' }, key());
    expect(await queueOf(answerId)).toEqual([{ cause: 'other', state: 'pending' }]);

    await testDb.db.execute(sql`update golden_review_queue q set state = 'accepted', decided_at = now(), decided_by_actor_id = ${fx.actorId} from chat_ratings r where r.id = q.rating_id and r.message_id = ${answerId}`);
    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'down', reason: 'outdated' }, key());
    expect(await queueOf(answerId)).toEqual([{ cause: 'other', state: 'accepted' }]);
    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'up' }, key());
    expect(await queueOf(answerId)).toEqual([{ cause: 'other', state: 'accepted' }]);
    expect(await domainErrorOf(core.unrateChatMessage(fx.ctx, id, answerId, key()))).toEqual(validationOf(['messageId'], 'rating_reviewed'));
  });

  it('[core:chat-rating-goes-to-queue] removing takes the rating and the pending one; with no rating, nothing changes; only the author rates', async () => {
    const { id, turn } = await rated();
    await answer(id, turn, 'Answer.', 'stopped');
    const answerId = turn.assistantMessageId;
    expect((await core.unrateChatMessage(fx.ctx, id, answerId, key())).response).toEqual({ messageId: answerId, feedback: null });
    await core.rateChatMessage(fx.ctx, id, answerId, { rating: 'down', reason: 'missing_context' }, key());
    expect(await queueOf(answerId)).toEqual([{ cause: 'context', state: 'pending' }]);
    expect((await core.unrateChatMessage(fx.ctx, id, answerId, key())).response.feedback).toBeNull();
    expect(await queueOf(answerId)).toEqual([]);
    expect((await core.getConversation(fx.ctx, id, {})).messages[1]?.feedback).toBeNull();

    const other = await otherPerson();
    expect(await domainErrorOf(core.rateChatMessage(other, id, answerId, { rating: 'up' }, key()))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.rateChatMessage(agentCtx(), id, answerId, { rating: 'up' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.rateChatMessage(fx.ctx, id, answerId, { rating: 'up', reason: 'other' }, key()))).toMatchObject({ kind: 'validation' });
  });

  it('[core:chat-rating-goes-to-queue] the reasons and the causes of the contract are the ones of the database', async () => {
    const enumOf = async (name: string) =>
      (await testDb.db.execute(sql`select e.enumlabel as label from pg_enum e join pg_type t on t.oid = e.enumtypid where t.typname = ${name} order by e.enumsortorder`)).rows.map(
        (row) => String(row['label']),
      );
    expect(await enumOf('chat_feedback_reason')).toEqual([...CHAT_FEEDBACK_REASONS]);
    expect(new Set(await enumOf('golden_cause'))).toEqual(new Set(['search', 'ranking', 'context', 'reasoning', 'outdated', 'other']));
  });
});

describe('"Local only" in the turn', () => {
  it('[core:chat-context-and-files] with a cloud model, "Local only" context or a conversation that already had "Local only" is ai_policy_local_only', async () => {
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(and(eq(spaces.workspaceId, fx.workspaceId), eq(spaces.id, fx.spaceId)));
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'local Secret' });
    const id = await conversation();
    const context = [{ kind: 'task' as const, id: task.id }];
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, sendInput('Summarize', { context })))).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
    expect(await testDb.db.$count(chatMessages, eq(chatMessages.conversationItemId, id))).toBe(0);

    const turn = await started(id, sendInput('Summarize', { context, ...LOCAL }));
    expect(turn.userMessage.context).toEqual([{ kind: 'task', id: task.id, label: 'local Secret', hint: task.ref }]);
    await answer(id, turn, 'Local summary.');
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, sendInput('And now in the cloud?')))).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
    await fail(id, await started(id, sendInput('More one local', LOCAL)));
    expect(await domainErrorOf(core.startChatTurn(fx.ctx, id, { kind: 'retry', answerId: randomUUID(), ...CLOUD }))).toEqual({ kind: 'conflict', reason: 'ai_policy_local_only' });
  });
});

describe('default conversation title by locale', () => {
  async function setLocale(locale: 'en' | 'pt-BR'): Promise<void> {
    const [actor] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
    await testDb.db.update(users).set({ locale }).where(eq(users.id, String(actor?.userId)));
  }

  it('[core:chat-default-title-locale] creates default title in the profile locale and renames from either default title even after switching locale', async () => {
    await setLocale('pt-BR');
    const ptCreated = await core.createConversation(fx.ctx, {}, key());
    expect(ptCreated.response.title).toBe('Nova conversa');
    await setLocale('en');
    await started(ptCreated.response.id, sendInput('What is overdue this week?'));
    expect((await core.getConversation(fx.ctx, ptCreated.response.id, {})).title).toBe('What is overdue this week?');

    const enCreated = await core.createConversation(fx.ctx, {}, key());
    expect(enCreated.response.title).toBe('New conversation');
    await setLocale('pt-BR');
    await started(enCreated.response.id, sendInput("What's due this week?"));
    expect((await core.getConversation(fx.ctx, enCreated.response.id, {})).title).toBe("What's due this week?");

    const custom = await core.createConversation(fx.ctx, { title: ' My custom title ' }, key());
    expect(custom.response.title).toBe('My custom title');
    await started(custom.response.id, sendInput('First question'));
    expect((await core.getConversation(fx.ctx, custom.response.id, {})).title).toBe('My custom title');

    const firstTurn = await core.startFirstChatTurn(fx.ctx, { messageId: randomUUID(), text: 'First direct question', context: [], ...CLOUD });
    if (firstTurn.kind !== 'started') throw new Error('expected started first turn');
    expect((await core.getConversation(fx.ctx, firstTurn.conversationId, {})).title).toBe('First direct question');
  });
});
