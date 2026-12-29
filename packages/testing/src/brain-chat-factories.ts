import {
  aiBudgets,
  aiUsage,
  chatConversations,
  chatMessages,
  chatRatings,
  chunks,
  createConnection,
  embeddingSpaces,
  evalRuns,
  goldenReviewQueue,
  projectionState,
  type Database,
} from '@physalis/db';
import { createHash } from 'node:crypto';
import { createList, createSpace, createUserActor, createWorkspace } from './factories.ts';
import { insertItemRow, insertTaskRow } from './rows.ts';

type Row<T extends { $inferSelect: unknown }> = T['$inferSelect'];
type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];
type WithParents<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K>>;

function onlyRow<T>(rows: readonly T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('The INSERT did not return the created row.');
  return row;
}

let counter = 0;

function nextNumber(): number {
  counter += 1;
  return counter;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function traceId(): string {
  return sha256(`trace-${String(nextNumber())}`).slice(0, 32);
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const FIRST_DAY_MS = Date.UTC(2030, 0, 1);

export type EmbeddingSpaceInput = WithParents<Insert<typeof embeddingSpaces>, 'workspaceId'>;

export async function createEmbeddingSpace(db: Database, input: EmbeddingSpaceInput): Promise<Row<typeof embeddingSpaces>> {
  return onlyRow(
    await db
      .insert(embeddingSpaces)
      .values({ provider: 'fake', model: `model-${String(nextNumber())}`, dimension: 3, preparationVersion: 1, metric: 'cosine', ...input })
      .returning(),
  );
}

export type ChunkRowInput = WithParents<Insert<typeof chunks>, 'workspaceId' | 'itemId'>;

export async function insertChunkRow(db: Database, input: ChunkRowInput): Promise<Row<typeof chunks>> {
  const text = input.text ?? `Passage ${String(nextNumber())}`;
  return onlyRow(
    await db
      .insert(chunks)
      .values({
        sourceRevision: 1,
        generation: 1,
        ordinal: nextNumber(),
        text,
        embeddedTextHash: sha256(text),
        tokenCount: 3,
        ...input,
      })
      .returning(),
  );
}

export type ProjectionStateInput = WithParents<Insert<typeof projectionState>, 'workspaceId' | 'itemId'>;

export async function createProjectionState(db: Database, input: ProjectionStateInput): Promise<Row<typeof projectionState>> {
  return onlyRow(
    await db
      .insert(projectionState)
      .values({ projection: 'chunks', ...input })
      .returning(),
  );
}

export type AiBudgetInput = WithParents<Insert<typeof aiBudgets>, 'workspaceId'>;

export async function createAiBudget(db: Database, input: AiBudgetInput): Promise<Row<typeof aiBudgets>> {
  const day = new Date(FIRST_DAY_MS + nextNumber() * DAY_MS).toISOString().slice(0, 10);
  return onlyRow(
    await db
      .insert(aiBudgets)
      .values({ provider: 'fake', day, limitMicros: 1_000_000, maxInFlight: 5, ...input })
      .returning(),
  );
}

export type AiUsageRowInput = WithParents<Insert<typeof aiUsage>, 'workspaceId' | 'provider' | 'day'>;

export async function insertAiUsageRow(db: Database, input: AiUsageRowInput): Promise<Row<typeof aiUsage>> {
  return onlyRow(
    await db
      .insert(aiUsage)
      .values({ feature: 'chat', model: 'test-model', reservedMicros: 1000, expiresAt: new Date(Date.now() + 5 * MINUTE_MS), ...input })
      .returning(),
  );
}

export type ChatConversationInput = WithParents<Insert<typeof chatConversations>, 'workspaceId'> & {
  authorActorId: string;
  title?: string;
  ref?: string;
};

export async function createChatConversation(
  db: Database,
  input: ChatConversationInput,
): Promise<{ item: Awaited<ReturnType<typeof insertItemRow>>; conversation: Row<typeof chatConversations> }> {
  const { authorActorId, title, ref, ...fields } = input;
  return db.transaction(async (tx) => {
    const item = await insertItemRow(tx, {
      workspaceId: input.workspaceId,
      authorActorId,
      type: 'chat',
      title: title ?? 'Chat of test',
      ref: ref ?? `CHAT-${String(nextNumber())}`,
    });
    const conversation = onlyRow(await tx.insert(chatConversations).values({ ...fields, itemId: item.id }).returning());
    return { item, conversation };
  });
}

export type ChatMessageInput = WithParents<Insert<typeof chatMessages>, 'workspaceId' | 'conversationItemId'>;

export async function insertChatMessage(db: Database, input: ChatMessageInput): Promise<Row<typeof chatMessages>> {
  const role = input.role ?? 'user';
  const assistantDefaults = role === 'assistant' ? { status: 'done' as const, provider: 'fake', model: 'test-model' } : {};
  return onlyRow(
    await db
      .insert(chatMessages)
      .values({ seq: nextNumber(), role, parts: [{ type: 'text', text: 'Hello' }], ...assistantDefaults, ...input })
      .returning(),
  );
}

export type ChatRatingInput = WithParents<Insert<typeof chatRatings>, 'workspaceId' | 'messageId' | 'actorId'>;

export async function createChatRating(db: Database, input: ChatRatingInput): Promise<Row<typeof chatRatings>> {
  return onlyRow(
    await db
      .insert(chatRatings)
      .values({ rating: 'up', ...input })
      .returning(),
  );
}

export type GoldenCandidateInput = WithParents<Insert<typeof goldenReviewQueue>, 'workspaceId' | 'ratingId'>;

export async function createGoldenCandidate(db: Database, input: GoldenCandidateInput): Promise<Row<typeof goldenReviewQueue>> {
  return onlyRow(
    await db
      .insert(goldenReviewQueue)
      .values({ cause: 'search', ...input })
      .returning(),
  );
}

export type EvalRunInput = WithParents<Insert<typeof evalRuns>, 'workspaceId'>;

export async function createEvalRun(db: Database, input: EvalRunInput): Promise<Row<typeof evalRuns>> {
  return onlyRow(
    await db
      .insert(evalRuns)
      .values({
        kind: 'retrieval',
        brainVersion: 'brain-of-test',
        datasetHash: sha256(`set-${String(nextNumber())}`),
        questions: 0,
        traceId: traceId(),
        ...input,
      })
      .returning(),
  );
}

export const SEEDED_VECTOR: readonly number[] = [0.25, -0.5, 1.5];

export interface EmbeddedChunkSeed {
  readonly workspaceId: string;
  readonly spaceId: string;
  readonly taskId: string;
  readonly chunkId: string;
  readonly vector: readonly number[];
}

export async function seedEmbeddedChunk(databaseUrl: string): Promise<EmbeddedChunkSeed> {
  const connection = createConnection(databaseUrl, { max: 2 });
  const { db } = connection;
  try {
    const workspace = await createWorkspace(db);
    const { actor } = await createUserActor(db, { workspaceId: workspace.id });
    const space = await createSpace(db, { workspaceId: workspace.id });
    const { list, notStarted } = await createList(db, { workspaceId: workspace.id, spaceId: space.id });
    const { item } = await insertTaskRow(db, { workspaceId: workspace.id, authorActorId: actor.id, listId: list.id, statusId: notStarted.id });
    const embeddingSpace = await createEmbeddingSpace(db, { workspaceId: workspace.id });
    const chunk = await insertChunkRow(db, {
      workspaceId: workspace.id,
      itemId: item.id,
      embeddingSpaceId: embeddingSpace.id,
      embeddingDimension: embeddingSpace.dimension,
      embedding: [...SEEDED_VECTOR],
      traceId: traceId(),
    });
    return { workspaceId: workspace.id, spaceId: embeddingSpace.id, taskId: item.id, chunkId: chunk.id, vector: SEEDED_VECTOR };
  } finally {
    await connection.close();
  }
}
