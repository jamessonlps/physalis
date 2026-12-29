import { chatConversations, chunks, embeddingSpaces, items } from '@physalis/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAiBudget,
  createChatConversation,
  createChatRating,
  createEmbeddingSpace,
  createEvalRun,
  createGoldenCandidate,
  createProjectionState,
  insertAiUsageRow,
  insertChatMessage,
  insertChunkRow,
  seedEmbeddedChunk,
  SEEDED_VECTOR,
} from './brain-chat-factories.ts';
import { createBrainChatScope } from './brain-chat-scope.ts';
import { openTestDb, type TestDb } from './test-db.ts';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[testing:brain-chat-factories] factories for the Brain, the AI budget, the chat and the evaluations', () => {
  it('[testing:brain-chat-factories] each factory writes a valid row with the defaults and accepts overrides', async () => {
    const db = testDb.db;
    const scope = await createBrainChatScope(db);
    const { workspaceId } = scope;

    const space = await createEmbeddingSpace(db, { workspaceId });
    const second = await createEmbeddingSpace(db, { workspaceId, metric: 'l2', dimension: 5 });
    expect(space).toMatchObject({ provider: 'fake', dimension: 3, preparationVersion: 1, metric: 'cosine', retiredAt: null });
    expect(second).toMatchObject({ metric: 'l2', dimension: 5 });
    expect(second.model).not.toBe(space.model);

    const plain = await insertChunkRow(db, { workspaceId, itemId: scope.taskId });
    const other = await insertChunkRow(db, { workspaceId, itemId: scope.taskId });
    expect(plain).toMatchObject({ generation: 1, sourceRevision: 1, embedding: null, traceId: null, metadata: {}, tokenCount: 3 });
    expect(plain.embeddedTextHash).toMatch(/^[0-9a-f]{64}$/);
    expect(other.ordinal).not.toBe(plain.ordinal);

    const state = await createProjectionState(db, { workspaceId, itemId: scope.taskId });
    expect(state).toMatchObject({ projection: 'chunks', desiredGeneration: 1, publishedGeneration: null });

    const budget = await createAiBudget(db, { workspaceId });
    const nextBudget = await createAiBudget(db, { workspaceId });
    expect(budget).toMatchObject({ provider: 'fake', limitMicros: 1_000_000, maxInFlight: 5, reservedMicros: 0, inFlight: 0 });
    expect(nextBudget.day).not.toBe(budget.day);
    const usage = await insertAiUsageRow(db, { workspaceId, provider: budget.provider, day: budget.day });
    expect(usage).toMatchObject({ state: 'reserved', feature: 'chat', reservedMicros: 1000, costMicros: null });
    expect(usage.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const { item, conversation } = await createChatConversation(db, { workspaceId, authorActorId: scope.actorId, title: 'Mine chat' });
    expect(item).toMatchObject({ type: 'chat', title: 'Mine chat' });
    expect(item.ref).toMatch(/^CHAT-\d+$/);
    expect(conversation).toMatchObject({ itemId: item.id, searchable: false });
    expect(await db.select().from(chatConversations).where(eq(chatConversations.itemId, item.id))).toHaveLength(1);

    const question = await insertChatMessage(db, { workspaceId, conversationItemId: item.id, authorActorId: scope.actorId });
    const answer = await insertChatMessage(db, { workspaceId, conversationItemId: item.id, role: 'assistant' });
    expect(question).toMatchObject({ role: 'user', authorActorId: scope.actorId, status: null });
    expect(answer).toMatchObject({ role: 'assistant', authorActorId: null, status: 'done', provider: 'fake' });
    expect(answer.seq).not.toBe(question.seq);

    const rating = await createChatRating(db, { workspaceId, messageId: answer.id, actorId: scope.actorId });
    expect(rating).toMatchObject({ rating: 'up', messageRole: 'assistant', reason: null });
    const down = await createChatRating(db, { workspaceId, messageId: answer.id, actorId: scope.agentId, rating: 'down', reason: 'outdated' });
    const candidate = await createGoldenCandidate(db, { workspaceId, ratingId: down.id });
    expect(candidate).toMatchObject({ cause: 'search', state: 'pending' });

    const run = await createEvalRun(db, { workspaceId });
    expect(run).toMatchObject({ kind: 'retrieval', status: 'running', questions: 0, costMicros: 0, finishedAt: null });
    expect(run.datasetHash).toMatch(/^[0-9a-f]{64}$/);
    const next = await createEvalRun(db, { workspaceId, kind: 'answers' });
    expect(next.datasetHash).not.toBe(run.datasetHash);
  });

  it('[testing:brain-chat-factories] createBrainChatScope returns one example of each parent, all from the same workspace', async () => {
    const scope = await createBrainChatScope(testDb.db);
    const found = await testDb.pool.query<{ n: number }>(
      `SELECT (
          (SELECT count(*) FROM items WHERE workspace_id = $1 AND id = $2 AND type = 'task')
        + (SELECT count(*) FROM embedding_spaces WHERE workspace_id = $1 AND id = $3)
        + (SELECT count(*) FROM ai_usage WHERE workspace_id = $1 AND id = $4 AND provider = $5 AND day = $6::date)
        + (SELECT count(*) FROM chat_conversations WHERE workspace_id = $1 AND item_id = $7)
        + (SELECT count(*) FROM items WHERE workspace_id = $1 AND id = $8 AND type = 'chat')
        + (SELECT count(*) FROM chat_messages WHERE workspace_id = $1 AND id = $9 AND role = 'user')
        + (SELECT count(*) FROM chat_messages WHERE workspace_id = $1 AND id = $10 AND role = 'assistant')
        + (SELECT count(*) FROM chat_ratings WHERE workspace_id = $1 AND id = $11 AND actor_id = $12)
       )::int AS n`,
      [
        scope.workspaceId,
        scope.taskId,
        scope.spaceId,
        scope.usageId,
        scope.budgetProvider,
        scope.budgetDay,
        scope.conversationId,
        scope.bareChatItemId,
        scope.userMessageId,
        scope.assistantMessageId,
        scope.ratingId,
        scope.actorId,
      ],
    );
    expect(found.rows).toEqual([{ n: 8 }]);
  });

  it('[testing:brain-chat-factories] seedEmbeddedChunk writes the space, task and chunk with a vector through its own database and returns the vector', async () => {
    const seed = await seedEmbeddedChunk(testDb.connectionString);

    expect(seed.vector).toEqual(SEEDED_VECTOR);
    expect(SEEDED_VECTOR).toHaveLength(3);
    const [chunk] = await testDb.db.select().from(chunks).where(eq(chunks.id, seed.chunkId));
    expect(chunk).toMatchObject({ workspaceId: seed.workspaceId, itemId: seed.taskId, embeddingSpaceId: seed.spaceId, embeddingDimension: 3 });
    expect(chunk?.embedding).toEqual([...seed.vector]);
    const [space] = await testDb.db.select().from(embeddingSpaces).where(eq(embeddingSpaces.id, seed.spaceId));
    expect(space?.dimension).toBe(3);
    const [task] = await testDb.db.select({ type: items.type }).from(items).where(eq(items.id, seed.taskId));
    expect(task?.type).toBe('task');
  });
});
