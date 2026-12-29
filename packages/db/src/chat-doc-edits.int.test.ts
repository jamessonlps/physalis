import {
  createBrainChatScope,
  createSpace,
  expectPostgresRefusal,
  insertChatMessage,
  insertDocOperationRow,
  insertDocRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, chatDocEdits, chatMessages, docOperations, docs, items } from './schema/index.ts';

let testDb: TestDb;
type Scope = BrainChatScope & {
  readonly docSpaceId: string;
  readonly docId: string;
  readonly activityId: string;
  readonly operationId: string;
};
let mine: Scope;
let other: Scope;

async function scopeWithEdit(db: TestDb['db']): Promise<Scope> {
  const scope = await createBrainChatScope(db);
  const space = await createSpace(db, { workspaceId: scope.workspaceId });
  const { item: doc } = await insertDocRow(db, { workspaceId: scope.workspaceId, authorActorId: scope.actorId, spaceId: space.id });
  const operation = await insertDocOperationRow(db, { workspaceId: scope.workspaceId, docItemId: doc.id, actorId: scope.agentId });
  const [row] = await db
    .insert(activity)
    .values({ workspaceId: scope.workspaceId, actorId: scope.agentId, operation: 'edit_doc', itemId: doc.id, before: null, after: { operationId: operation.id }, revision: null })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('activity not stored');
  return { ...scope, docSpaceId: space.id, docId: doc.id, activityId: row.id, operationId: operation.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  mine = await scopeWithEdit(testDb.db);
  other = await scopeWithEdit(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

async function freshAnswer(): Promise<string> {
  return (await insertChatMessage(testDb.db, { workspaceId: mine.workspaceId, conversationItemId: mine.conversationId, role: 'assistant' })).id;
}

async function freshOperation(docId = mine.docId): Promise<string> {
  return (await insertDocOperationRow(testDb.db, { workspaceId: mine.workspaceId, docItemId: docId, actorId: mine.agentId })).id;
}

const edit = (overrides: Partial<typeof chatDocEdits.$inferInsert> = {}) => ({
  workspaceId: mine.workspaceId,
  messageId: mine.assistantMessageId,
  seq: 1,
  docItemId: mine.docId,
  title: 'Plan for the quarter',
  operationId: mine.operationId,
  activityId: mine.activityId,
  requestedByActorId: mine.actorId,
  ...overrides,
});

async function undone(overrides: Partial<typeof chatDocEdits.$inferInsert> = {}) {
  return edit({
    messageId: await freshAnswer(),
    operationId: await freshOperation(),
    state: 'undone',
    undoneAt: new Date(),
    undoOperationId: await freshOperation(),
    undoneByActorId: mine.actorId,
    restoredCount: 1,
    keptCount: 0,
    ...overrides,
  });
}

describe('[db:brain-revert-table] the cards of the Brain doc edits', () => {
  it('[db:brain-revert-table] the order 0 is refused and an applied card from the same workspace is recorded without an undo', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ seq: 0 })), { code: checkViolation, constraint: 'chat_doc_edits_seq_check' });
    const [row] = await db().insert(chatDocEdits).values(edit({ messageId: await freshAnswer(), operationId: await freshOperation() })).returning();
    expect(row).toMatchObject({ state: 'applied', messageRole: 'assistant', undoneAt: null, undoOperationId: null, undoneByActorId: null, restoredCount: null, keptCount: null });
  });

  it('[db:brain-revert-table] the order 11 is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ seq: 11 })), { code: checkViolation, constraint: 'chat_doc_edits_seq_check' });
  });

  it('[db:brain-revert-table] the role of the message must be the answer', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ messageRole: 'user' })), { code: checkViolation, constraint: 'chat_doc_edits_message_role_check' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ messageId: mine.userMessageId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_message_fk' });
  });

  it('[db:brain-revert-table] an empty title is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ title: '' })), { code: checkViolation, constraint: 'chat_doc_edits_title_check' });
  });

  it('[db:brain-revert-table] a title with 501 characters is refused and one with 500 is recorded', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ title: 'a'.repeat(501) })), { code: checkViolation, constraint: 'chat_doc_edits_title_check' });
    const [row] = await db().insert(chatDocEdits).values(edit({ messageId: await freshAnswer(), operationId: await freshOperation(), title: 'a'.repeat(500) })).returning();
    expect(row?.title).toHaveLength(500);
  });

  it('[db:brain-revert-table] a state outside the list is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ state: 'pending' })), { code: checkViolation, constraint: 'chat_doc_edits_state_check' });
  });

  it('[db:brain-revert-table] an undone card without the undo operation is refused, and with everything filled it is recorded', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoOperationId: null })), { code: checkViolation, constraint: 'chat_doc_edits_undone_check' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoneByActorId: null })), { code: checkViolation, constraint: 'chat_doc_edits_undone_check' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoneAt: null })), { code: checkViolation, constraint: 'chat_doc_edits_undone_check' });
    const [row] = await db().insert(chatDocEdits).values(await undone({ restoredCount: 2, keptCount: 1 })).returning();
    expect(row).toMatchObject({ state: 'undone', restoredCount: 2, keptCount: 1, undoneByActorId: mine.actorId });
  });

  it('[db:brain-revert-table] an applied card with the restored count is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ restoredCount: 1 })), { code: checkViolation, constraint: 'chat_doc_edits_undone_check' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ undoneAt: new Date() })), { code: checkViolation, constraint: 'chat_doc_edits_undone_check' });
  });

  it('[db:brain-revert-table] an undone card that restores zero passages is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ restoredCount: 0 })), { code: checkViolation, constraint: 'chat_doc_edits_counts_check' });
  });

  it('[db:brain-revert-table] a negative kept count is refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ keptCount: -1 })), { code: checkViolation, constraint: 'chat_doc_edits_counts_check' });
  });

  it('[db:brain-revert-table] the answer, the doc and the activity of another workspace are refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ messageId: other.assistantMessageId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_message_fk' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ docItemId: other.docId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_doc_fk' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ docItemId: mine.taskId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_doc_fk' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ activityId: other.activityId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_activity_fk' });
  });

  it('[db:brain-revert-table] the operation and the undo operation of another workspace are refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ operationId: other.operationId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_operation_fk' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoOperationId: other.operationId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_undo_operation_fk' });
  });

  it('[db:brain-revert-table] the requester and who undid it from another workspace are refused', async () => {
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ requestedByActorId: other.actorId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_requested_by_fk' });
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoneByActorId: other.actorId })), { code: foreignKeyViolation, constraint: 'chat_doc_edits_undone_by_fk' });
  });

  it('[db:brain-revert-table] an operation has at most one card', async () => {
    const operationId = await freshOperation();
    await db().insert(chatDocEdits).values(edit({ messageId: await freshAnswer(), operationId }));
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ messageId: await freshAnswer(), operationId })), { code: uniqueViolation, constraint: 'chat_doc_edits_operation_unique' });
  });

  it('[db:brain-revert-table] an undo operation belongs to at most one card', async () => {
    const undoOperationId = await freshOperation();
    await db().insert(chatDocEdits).values(await undone({ undoOperationId }));
    await expectPostgresRefusal(db().insert(chatDocEdits).values(await undone({ undoOperationId })), { code: uniqueViolation, constraint: 'chat_doc_edits_undo_operation_unique' });
  });

  it('[db:brain-revert-table] the order is unique per answer', async () => {
    const messageId = await freshAnswer();
    await db().insert(chatDocEdits).values(edit({ messageId, seq: 4, operationId: await freshOperation() }));
    await expectPostgresRefusal(db().insert(chatDocEdits).values(edit({ messageId, seq: 4, operationId: await freshOperation() })), {
      code: uniqueViolation,
      constraint: 'chat_doc_edits_message_seq_unique',
    });
  });

  it('[db:brain-revert-table] deleting the answer takes its cards with it', async () => {
    const messageId = await freshAnswer();
    await db().insert(chatDocEdits).values(edit({ messageId, operationId: await freshOperation() }));
    await db().delete(chatMessages).where(eq(chatMessages.id, messageId));
    expect(await db().select({ id: chatDocEdits.id }).from(chatDocEdits).where(eq(chatDocEdits.messageId, messageId))).toEqual([]);
  });

  it('[db:brain-revert-table] deleting the doc takes its cards with it, and the answer\'s other cards stay', async () => {
    const answer = await freshAnswer();
    const { item: doomed } = await insertDocRow(db(), { workspaceId: mine.workspaceId, authorActorId: mine.actorId, spaceId: mine.docSpaceId });
    await db().insert(chatDocEdits).values(edit({ messageId: answer, seq: 1, docItemId: doomed.id, operationId: await freshOperation() }));
    await db().insert(chatDocEdits).values(edit({ messageId: answer, seq: 2, operationId: await freshOperation() }));

    await db().delete(docs).where(eq(docs.itemId, doomed.id));
    await db().delete(items).where(eq(items.id, doomed.id));

    const left = await db().select({ seq: chatDocEdits.seq, docItemId: chatDocEdits.docItemId }).from(chatDocEdits).where(eq(chatDocEdits.messageId, answer));
    expect(left).toEqual([{ seq: 2, docItemId: mine.docId }]);
  });

  it('[db:brain-revert-table] an operation with a card cannot be deleted before the card (no cascade)', async () => {
    const operationId = await freshOperation();
    await db().insert(chatDocEdits).values(edit({ messageId: await freshAnswer(), operationId }));
    await expectPostgresRefusal(db().delete(docOperations).where(eq(docOperations.id, operationId)), { code: foreignKeyViolation, constraint: 'chat_doc_edits_operation_fk' });
    await db().delete(chatDocEdits).where(eq(chatDocEdits.operationId, operationId));
    await db().delete(docOperations).where(eq(docOperations.id, operationId));
    expect(await db().select({ id: docOperations.id }).from(docOperations).where(eq(docOperations.id, operationId))).toEqual([]);
  });
});
