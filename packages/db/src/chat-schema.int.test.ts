import {
  createBrainChatScope,
  createChatConversation,
  createChatRating,
  expectPostgresRefusal,
  insertAiUsageRow,
  insertChatMessage,
  insertItemRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatConversations, chatMessages, chatRatings } from './schema/index.ts';

let testDb: TestDb;
let scope: BrainChatScope;

beforeAll(async () => {
  testDb = await openTestDb();
  scope = await createBrainChatScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, uniqueViolation, foreignKeyViolation } = PG_ERROR;
const KIB = 1024;

const newConversation = (overrides: Partial<Parameters<typeof createChatConversation>[1]> = {}) =>
  createChatConversation(db(), { workspaceId: scope.workspaceId, authorActorId: scope.actorId, ...overrides });

const userMessage = (conversationItemId: string, overrides: Partial<Parameters<typeof insertChatMessage>[1]> = {}) =>
  insertChatMessage(db(), { workspaceId: scope.workspaceId, conversationItemId, authorActorId: scope.actorId, ...overrides });

const assistantMessage = (conversationItemId: string, overrides: Partial<Parameters<typeof insertChatMessage>[1]> = {}) =>
  insertChatMessage(db(), { workspaceId: scope.workspaceId, conversationItemId, role: 'assistant', ...overrides });

describe('conversations', () => {
  it('[db:chat-conversation-only-chat] a conversation on an item that is not a chat is refused, and so are two rows for the same item; the searchable default is false; a provider without a model is refused', async () => {
    const { item, conversation } = await newConversation({ title: 'Week plan' });
    expect(item).toMatchObject({ type: 'chat', title: 'Week plan' });
    expect(item.ref).toMatch(/^CHAT-[1-9][0-9]*$/);
    expect(conversation).toMatchObject({ itemId: item.id, itemType: 'chat', searchable: false, provider: null, model: null, lastMessageAt: null });

    const doc = await insertItemRow(db(), { workspaceId: scope.workspaceId, authorActorId: scope.actorId, type: 'doc' });
    await expectPostgresRefusal(db().insert(chatConversations).values({ workspaceId: scope.workspaceId, itemId: doc.id }), {
      code: foreignKeyViolation,
      constraint: 'chat_conversations_item_fk',
    });
    await expectPostgresRefusal(db().insert(chatConversations).values({ workspaceId: scope.workspaceId, itemId: doc.id, itemType: 'doc' }), {
      code: checkViolation,
      constraint: 'chat_conversations_item_type_check',
    });
    await expectPostgresRefusal(db().insert(chatConversations).values({ workspaceId: scope.workspaceId, itemId: item.id }), {
      code: uniqueViolation,
      constraint: 'chat_conversations_pkey',
    });

    await expectPostgresRefusal(newConversation({ provider: 'fake' }), { code: checkViolation, constraint: 'chat_conversations_selection_check' });
    await expectPostgresRefusal(newConversation({ model: 'model' }), { code: checkViolation, constraint: 'chat_conversations_selection_check' });
    await expect(newConversation({ provider: 'fake', model: 'model', searchable: true })).resolves.toMatchObject({
      conversation: { provider: 'fake', model: 'model', searchable: true },
    });
  });
});

describe('messages', () => {
  it('[db:chat-message] parts that are not an array or exceed 256 KiB, seq 0 and a repeated seq in the conversation are refused', async () => {
    const { item } = await newConversation();
    const parts = { code: checkViolation, constraint: 'chat_messages_parts_check' };

    for (const bad of [{ type: 'text' }, 'text', 7, true]) {
      await expectPostgresRefusal(userMessage(item.id, { parts: bad }), parts);
    }
    await expectPostgresRefusal(userMessage(item.id, { parts: null }), { code: PG_ERROR.notNullViolation });
    const limit = 256 * KIB;
    await expect(userMessage(item.id, { parts: ['x'.repeat(limit - 4)] })).resolves.toBeDefined();
    await expectPostgresRefusal(userMessage(item.id, { parts: ['x'.repeat(limit - 3)] }), parts);
    await expect(userMessage(item.id, { parts: [] })).resolves.toMatchObject({ parts: [] });

    await expectPostgresRefusal(userMessage(item.id, { seq: 0 }), { code: checkViolation, constraint: 'chat_messages_seq_check' });
    await userMessage(item.id, { seq: 1000 });
    await expectPostgresRefusal(assistantMessage(item.id, { seq: 1000 }), { code: uniqueViolation, constraint: 'chat_messages_conversation_seq_unique' });
    const other = await newConversation();
    await expect(userMessage(other.item.id, { seq: 1000 })).resolves.toBeDefined();
  });

  it('[db:chat-message] the person authors the user\'s message, and only them; status, provider, model, usage and error exist only on the answer; failed if and only if there is an error_code', async () => {
    const { item } = await newConversation();
    const author = { code: checkViolation, constraint: 'chat_messages_author_check' };
    const status = { code: checkViolation, constraint: 'chat_messages_status_check' };
    const assistantOnly = { code: checkViolation, constraint: 'chat_messages_assistant_only_check' };
    const failed = { code: checkViolation, constraint: 'chat_messages_failed_check' };

    await expectPostgresRefusal(insertChatMessage(db(), { workspaceId: scope.workspaceId, conversationItemId: item.id }), author);
    await expectPostgresRefusal(assistantMessage(item.id, { authorActorId: scope.actorId }), author);
    await expectPostgresRefusal(userMessage(item.id, { status: 'done' }), status);
    await expectPostgresRefusal(assistantMessage(item.id, { status: null }), status);
    await expectPostgresRefusal(userMessage(item.id, { provider: 'fake', model: 'model' }), assistantOnly);
    await expectPostgresRefusal(userMessage(item.id, { usageId: scope.usageId }), assistantOnly);

    await expectPostgresRefusal(assistantMessage(item.id, { provider: 'fake', model: null }), { code: checkViolation, constraint: 'chat_messages_selection_check' });
    await expectPostgresRefusal(assistantMessage(item.id, { status: 'failed' }), failed);
    await expectPostgresRefusal(assistantMessage(item.id, { status: 'done', errorCode: 'provider_error' }), failed);
    await expectPostgresRefusal(assistantMessage(item.id, { status: 'streaming', errorCode: 'provider_error' }), failed);
    await expectPostgresRefusal(assistantMessage(item.id, { status: 'failed', errorCode: 'Error With Uppercase' }), {
      code: checkViolation,
      constraint: 'chat_messages_error_code_check',
    });
    await expectPostgresRefusal(assistantMessage(item.id, { traceId: 'not hex' }), { code: checkViolation, constraint: 'chat_messages_trace_check' });

    await expect(userMessage(item.id)).resolves.toMatchObject({ role: 'user', status: null, provider: null, usageId: null });
    await expect(assistantMessage(item.id, { status: 'failed', errorCode: 'provider_error' })).resolves.toMatchObject({ status: 'failed', errorCode: 'provider_error' });
    for (const next of ['streaming', 'done', 'stopped'] as const) {
      await expect(assistantMessage(item.id, { status: next })).resolves.toMatchObject({ status: next });
    }
    const usage = await insertAiUsageRow(db(), { workspaceId: scope.workspaceId, provider: scope.budgetProvider, day: scope.budgetDay });
    await expect(assistantMessage(item.id, { usageId: usage.id, traceId: randomBytes(16).toString('hex') })).resolves.toMatchObject({ usageId: usage.id });
  });

  it('[db:chat-message] deleting the conversation deletes its messages and their feedback', async () => {
    const { item } = await newConversation();
    const question = await userMessage(item.id);
    const answer = await assistantMessage(item.id);
    await createChatRating(db(), { workspaceId: scope.workspaceId, messageId: answer.id, actorId: scope.actorId });

    await db().delete(chatConversations).where(eq(chatConversations.itemId, item.id));

    expect(await db().select().from(chatMessages).where(eq(chatMessages.conversationItemId, item.id))).toEqual([]);
    expect(await db().select().from(chatRatings).where(eq(chatRatings.messageId, answer.id))).toEqual([]);
    expect(question.id).not.toBe(answer.id);
  });
});

describe('feedback', () => {
  const rate = (messageId: string, overrides: Partial<Parameters<typeof createChatRating>[1]> = {}) =>
    createChatRating(db(), { workspaceId: scope.workspaceId, messageId, actorId: scope.actorId, ...overrides });

  it('[db:chat-rating] rating a user message is refused, and so is a second rating by the same person (the change is an UPDATE)', async () => {
    const { item } = await newConversation();
    const question = await userMessage(item.id);
    const answer = await assistantMessage(item.id);

    await expectPostgresRefusal(rate(question.id), { code: foreignKeyViolation, constraint: 'chat_ratings_message_fk' });
    await expectPostgresRefusal(rate(answer.id, { messageRole: 'user' }), { code: checkViolation, constraint: 'chat_ratings_message_role_check' });

    const first = await rate(answer.id);
    expect(first).toMatchObject({ rating: 'up', reason: null, note: null, messageRole: 'assistant' });
    await expectPostgresRefusal(rate(answer.id, { rating: 'down' }), { code: uniqueViolation, constraint: 'chat_ratings_message_actor_unique' });
    await expect(rate(answer.id, { actorId: scope.agentId })).resolves.toBeDefined();

    await db().update(chatRatings).set({ rating: 'down', reason: 'not_found', note: 'Missed the task: the right one' }).where(eq(chatRatings.id, first.id));
    const [swapped] = await db().select().from(chatRatings).where(eq(chatRatings.id, first.id));
    expect(swapped).toMatchObject({ rating: 'down', reason: 'not_found', note: 'Missed the task: the right one' });
    await expectPostgresRefusal(db().update(chatRatings).set({ rating: 'up' }).where(eq(chatRatings.id, first.id)), {
      code: checkViolation,
      constraint: 'chat_ratings_down_only_check',
    });
  });

  it('[db:chat-rating] a reason or note on an up rating, and a note that is only spaces or above 1000, are refused; deleting the message deletes the rating', async () => {
    const { item } = await newConversation();
    const answer = await assistantMessage(item.id);
    const down = { code: checkViolation, constraint: 'chat_ratings_down_only_check' };
    const note = { code: checkViolation, constraint: 'chat_ratings_note_check' };

    await expectPostgresRefusal(rate(answer.id, { reason: 'outdated' }), down);
    await expectPostgresRefusal(rate(answer.id, { note: 'A note' }), down);
    await expectPostgresRefusal(rate(answer.id, { rating: 'down', note: '   ' }), note);
    await expectPostgresRefusal(rate(answer.id, { rating: 'down', note: '' }), note);
    await expectPostgresRefusal(rate(answer.id, { rating: 'down', note: ' with space' }), note);
    await expectPostgresRefusal(rate(answer.id, { rating: 'down', note: 'a'.repeat(1001) }), note);
    await expectPostgresRefusal(
      testDb.pool.query(
        `INSERT INTO chat_ratings (workspace_id, message_id, actor_id, rating, reason) VALUES ($1, $2, $3, 'down', 'bad')`,
        [scope.workspaceId, answer.id, scope.actorId],
      ),
      { code: PG_ERROR.invalidTextRepresentation },
    );
    await expect(rate(answer.id, { rating: 'down', reason: 'wrong_source', note: 'a'.repeat(1000) })).resolves.toMatchObject({ reason: 'wrong_source' });

    await db().delete(chatMessages).where(eq(chatMessages.id, answer.id));
    expect(await db().select().from(chatRatings).where(eq(chatRatings.messageId, answer.id))).toEqual([]);
  });
});
