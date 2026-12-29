import {
  createBrainChatScope,
  createChatRating,
  createEvalRun,
  createGoldenCandidate,
  createProjectionState,
  expectPostgresRefusal,
  insertAiUsageRow,
  insertChatMessage,
  insertChunkRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatConversations } from './schema/index.ts';

let testDb: TestDb;
let foreign: BrainChatScope;

beforeAll(async () => {
  testDb = await openTestDb();
  foreign = await createBrainChatScope(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

type Case = (own: BrainChatScope, target: BrainChatScope) => PromiseLike<unknown>;

const db = () => testDb.db;
const trace = () => randomBytes(16).toString('hex');

const CASES: Record<string, Case> = {
  chunks_item_fk: (o, t) => insertChunkRow(db(), { workspaceId: o.workspaceId, itemId: t.taskId }),
  chunks_space_fk: (o, t) =>
    insertChunkRow(db(), {
      workspaceId: o.workspaceId,
      itemId: o.taskId,
      embeddingSpaceId: t.spaceId,
      embeddingDimension: 3,
      embedding: [1, 2, 3],
      traceId: trace(),
    }),
  projection_state_item_fk: (o, t) => createProjectionState(db(), { workspaceId: o.workspaceId, itemId: t.taskId }),
  ai_usage_budget_fk: (o, t) => insertAiUsageRow(db(), { workspaceId: o.workspaceId, provider: t.budgetProvider, day: t.budgetDay }),
  ai_usage_actor_fk: (o, t) =>
    insertAiUsageRow(db(), { workspaceId: o.workspaceId, provider: o.budgetProvider, day: o.budgetDay, actorId: t.actorId }),
  chat_conversations_item_fk: (o, t) => db().insert(chatConversations).values({ workspaceId: o.workspaceId, itemId: t.bareChatItemId }),
  chat_messages_conversation_fk: (o, t) =>
    insertChatMessage(db(), { workspaceId: o.workspaceId, conversationItemId: t.conversationId, authorActorId: o.actorId }),
  chat_messages_author_fk: (o, t) =>
    insertChatMessage(db(), { workspaceId: o.workspaceId, conversationItemId: o.conversationId, authorActorId: t.actorId }),
  chat_messages_usage_fk: (o, t) =>
    insertChatMessage(db(), { workspaceId: o.workspaceId, conversationItemId: o.conversationId, role: 'assistant', usageId: t.usageId }),
  chat_ratings_message_fk: (o, t) => createChatRating(db(), { workspaceId: o.workspaceId, messageId: t.assistantMessageId, actorId: o.agentId }),
  chat_ratings_actor_fk: (o, t) => createChatRating(db(), { workspaceId: o.workspaceId, messageId: o.assistantMessageId, actorId: t.agentId }),
  golden_review_queue_rating_fk: (o, t) => createGoldenCandidate(db(), { workspaceId: o.workspaceId, ratingId: t.ratingId }),
  golden_review_queue_decided_by_fk: (o, t) =>
    createGoldenCandidate(db(), {
      workspaceId: o.workspaceId,
      ratingId: o.ratingId,
      state: 'accepted',
      decidedByActorId: t.actorId,
      decidedAt: new Date(Date.now() + 60_000),
    }),
  eval_runs_space_fk: (o, t) => createEvalRun(db(), { workspaceId: o.workspaceId, embeddingSpaceId: t.spaceId }),
};

const NEW_TABLES = [
  'embedding_spaces',
  'chunks',
  'projection_state',
  'ai_budgets',
  'ai_usage',
  'chat_conversations',
  'chat_messages',
  'chat_ratings',
  'golden_review_queue',
  'eval_runs',
];

describe('[db:brain-workspace-isolation] no relation of the Brain, the AI and the chat crosses workspaces', () => {
  it.each(Object.keys(CASES))(
    '[db:brain-workspace-isolation] %s refuses the parent from another workspace and accepts the one from its own',
    async (name) => {
      const run = CASES[name];
      if (run === undefined) throw new Error(`Case ${name} has no function.`);
      const own = await createBrainChatScope(testDb.db);

      await expectPostgresRefusal(run(own, foreign), { code: PG_ERROR.foreignKeyViolation, constraint: name });

      await expect(Promise.resolve(run(own, own))).resolves.toBeDefined();
    },
  );

  it('[db:brain-workspace-isolation] the cases cover every composite foreign key of the new tables, with none left over', async () => {
    const result = await testDb.pool.query<{ name: string }>(
      `SELECT c.conname AS name FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE c.contype = 'f' AND n.nspname = 'public'
         AND c.confrelid::regclass::text NOT IN ('workspaces', 'users')
         AND c.conrelid::regclass::text = ANY($1::text[])`,
      [NEW_TABLES],
    );
    expect(result.rows.map((row) => row.name).sort()).toEqual(Object.keys(CASES).sort());
  });

  it('[db:brain-workspace-isolation] only the tables with no parent in the workspace (spaces, budgets and evaluation runs) have the simple key to the workspace', async () => {
    const result = await testDb.pool.query<{ name: string }>(
      `SELECT c.conname AS name FROM pg_constraint c
       WHERE c.contype = 'f' AND c.confrelid = 'public.workspaces'::regclass AND c.conrelid::regclass::text = ANY($1::text[])`,
      [NEW_TABLES],
    );
    expect(result.rows.map((row) => row.name).sort()).toEqual(['ai_budgets_workspace_fk', 'embedding_spaces_workspace_fk', 'eval_runs_workspace_fk']);
  });
});
