import { createBrainChatScope, expectPostgresRefusal, insertChatMessage, insertItemRow, openTestDb, PG_ERROR, type BrainChatScope, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, chatDocActions, items } from './schema/index.ts';

let testDb: TestDb;
type Scope = BrainChatScope & { readonly docId: string; readonly activityId: string };
let mine: Scope;
let other: Scope;

async function scopeWithDoc(db: TestDb['db']): Promise<Scope> {
  const scope = await createBrainChatScope(db);
  const doc = await insertItemRow(db, { workspaceId: scope.workspaceId, authorActorId: scope.actorId, type: 'doc' });
  const [row] = await db
    .insert(activity)
    .values({ workspaceId: scope.workspaceId, actorId: scope.agentId, operation: 'archive_doc', itemId: doc.id, before: { archivedAt: null }, after: { archivedAt: '2026-11-27T12:00:00.000Z' }, revision: 2 })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('activity not stored');
  return { ...scope, docId: doc.id, activityId: row.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  mine = await scopeWithDoc(testDb.db);
  other = await scopeWithDoc(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

async function freshAnswer(): Promise<string> {
  return (await insertChatMessage(testDb.db, { workspaceId: mine.workspaceId, conversationItemId: mine.conversationId, role: 'assistant' })).id;
}

const action = (overrides: Partial<typeof chatDocActions.$inferInsert> = {}) => ({
  workspaceId: mine.workspaceId,
  messageId: mine.assistantMessageId,
  seq: 1,
  docId: mine.docId,
  action: 'archive',
  stateBefore: 'active',
  stateAfter: 'archived',
  title: 'Plan for the quarter',
  activityId: mine.activityId,
  requestedByActorId: mine.actorId,
  ...overrides,
});

describe('[db:chat-doc-actions] the Brain\'s lifecycle actions on docs', () => {
  it('[db:chat-doc-actions] the database refuses an action whose answer, doc, activity or requester belongs to another workspace, a question in place of an answer, and an item that is not a doc', async () => {
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ messageId: other.assistantMessageId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_message_fk' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ messageId: mine.userMessageId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_message_fk' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ docId: other.docId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_doc_fk' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ docId: mine.taskId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_doc_fk' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ activityId: other.activityId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_activity_fk' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ requestedByActorId: other.actorId })), { code: foreignKeyViolation, constraint: 'chat_doc_actions_requested_by_fk' });
    const [row] = await db().insert(chatDocActions).values(action({ messageId: await freshAnswer() })).returning();
    expect(row).toMatchObject({ state: 'applied', undoneAt: null, messageRole: 'assistant', docType: 'doc' });
  });

  it('[db:chat-doc-actions] the checks: order from 1 to 10 and unique per answer, a known action, known and different states, a title and an undo with a date', async () => {
    const used = action({ messageId: await freshAnswer(), seq: 10 });
    await db().insert(chatDocActions).values(used);
    await expectPostgresRefusal(db().insert(chatDocActions).values({ ...used, action: 'delete' }), { code: uniqueViolation, constraint: 'chat_doc_actions_message_seq_unique' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ seq: 11 })), { code: checkViolation, constraint: 'chat_doc_actions_seq_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ seq: 0 })), { code: checkViolation, constraint: 'chat_doc_actions_seq_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ action: 'purge' })), { code: checkViolation, constraint: 'chat_doc_actions_action_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ stateAfter: 'gone' })), { code: checkViolation, constraint: 'chat_doc_actions_states_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ stateBefore: 'deleted' })), { code: checkViolation, constraint: 'chat_doc_actions_states_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ stateAfter: 'active' })), { code: checkViolation, constraint: 'chat_doc_actions_states_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ title: '' })), { code: checkViolation, constraint: 'chat_doc_actions_title_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ state: 'pending' })), { code: checkViolation, constraint: 'chat_doc_actions_state_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ state: 'undone' })), { code: checkViolation, constraint: 'chat_doc_actions_undone_check' });
    await expectPostgresRefusal(db().insert(chatDocActions).values(action({ undoneAt: new Date() })), { code: checkViolation, constraint: 'chat_doc_actions_undone_check' });
    for (const [kind, before, after] of [
      ['delete', 'archived', 'archived_trash'],
      ['restore', 'archived', 'active'],
      ['restore_from_trash', 'trash', 'active'],
    ] as const) {
      const [row] = await db().insert(chatDocActions).values(action({ messageId: await freshAnswer(), action: kind, stateBefore: before, stateAfter: after })).returning();
      expect(row).toMatchObject({ action: kind, stateBefore: before, stateAfter: after });
    }
    const [undone] = await db().insert(chatDocActions).values(action({ messageId: await freshAnswer(), state: 'undone', undoneAt: new Date() })).returning();
    expect(undone?.state).toBe('undone');
  });

  it('[db:chat-doc-actions] deleting the doc (the purge) takes its actions with it, and the answer\'s other rows stay', async () => {
    const answer = await freshAnswer();
    const doomed = await insertItemRow(db(), { workspaceId: mine.workspaceId, authorActorId: mine.actorId, type: 'doc' });
    await db().insert(chatDocActions).values(action({ messageId: answer, seq: 1, docId: doomed.id }));
    await db().insert(chatDocActions).values(action({ messageId: answer, seq: 2 }));

    await db().delete(items).where(eq(items.id, doomed.id));

    const left = await db().select({ seq: chatDocActions.seq, docId: chatDocActions.docId }).from(chatDocActions).where(eq(chatDocActions.messageId, answer));
    expect(left).toEqual([{ seq: 2, docId: mine.docId }]);
  });
});
