import { createBrainChatScope, expectPostgresRefusal, insertChatMessage, insertItemRow, openTestDb, PG_ERROR, type BrainChatScope, type TestDb } from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, actors, chatTaskEdits } from './schema/index.ts';

let testDb: TestDb;
let mine: BrainChatScope & { readonly activityId: string };
let other: BrainChatScope & { readonly activityId: string };

async function scopeWithActivity(db: TestDb['db']): Promise<BrainChatScope & { readonly activityId: string }> {
  const scope = await createBrainChatScope(db);
  const [row] = await db
    .insert(activity)
    .values({ workspaceId: scope.workspaceId, actorId: scope.agentId, operation: 'update_task', itemId: scope.taskId, before: {}, after: {}, revision: 2 })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('activity not stored');
  return { ...scope, activityId: row.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  mine = await scopeWithActivity(testDb.db);
  other = await scopeWithActivity(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

async function freshAnswer(): Promise<string> {
  return (await insertChatMessage(testDb.db, { workspaceId: mine.workspaceId, conversationItemId: mine.conversationId, role: 'assistant' })).id;
}

const edit = (overrides: Partial<typeof chatTaskEdits.$inferInsert> = {}) => {
  return {
    workspaceId: mine.workspaceId,
    messageId: mine.assistantMessageId,
    seq: 1,
    taskId: mine.taskId,
    before: { priority: null },
    after: { priority: 'high' },
    revisionAfter: 2,
    title: 'Review the contract',
    changes: [{ field: 'priority', label: 'Priority', before: '—', after: 'High' }],
    activityId: mine.activityId,
    requestedByActorId: mine.actorId,
    ...overrides,
  };
};

describe('[db:chat-edit-fk] the Brain\'s edit and the Brain actor', () => {
  it('[db:chat-edit-fk] the database refuses an edit whose message, task, activity or requester belongs to another workspace, a question in place of an answer, and an item that is not a task', async () => {
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ messageId: other.assistantMessageId })), { code: foreignKeyViolation, constraint: 'chat_task_edits_message_fk' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ messageId: mine.userMessageId })), { code: foreignKeyViolation, constraint: 'chat_task_edits_message_fk' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ taskId: other.taskId })), { code: foreignKeyViolation, constraint: 'chat_task_edits_task_fk' });
    const doc = await insertItemRow(db(), { workspaceId: mine.workspaceId, authorActorId: mine.actorId, type: 'doc' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ taskId: doc.id })), { code: foreignKeyViolation, constraint: 'chat_task_edits_task_fk' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ activityId: other.activityId })), { code: foreignKeyViolation, constraint: 'chat_task_edits_activity_fk' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ requestedByActorId: other.actorId })), { code: foreignKeyViolation, constraint: 'chat_task_edits_requested_by_fk' });
    const [row] = await db().insert(chatTaskEdits).values(edit({ messageId: await freshAnswer() })).returning();
    expect(row).toMatchObject({ state: 'applied', undoneAt: null, revisionAfter: 2 });
  });

  it('[db:chat-edit-fk] the checks: order from 1 to 10 and unique per answer, fields as an object with a change, revision after >= 1, known state, and an undo with a date', async () => {
    const used = edit({ messageId: await freshAnswer(), seq: 10 });
    await db().insert(chatTaskEdits).values(used);
    await expectPostgresRefusal(db().insert(chatTaskEdits).values({ ...used, seq: 10 }), { code: uniqueViolation, constraint: 'chat_task_edits_message_seq_unique' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ seq: 11 })), { code: checkViolation, constraint: 'chat_task_edits_seq_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ seq: 0 })), { code: checkViolation, constraint: 'chat_task_edits_seq_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ after: {} })), { code: checkViolation, constraint: 'chat_task_edits_changes_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ before: [] })), { code: checkViolation, constraint: 'chat_task_edits_changes_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ revisionAfter: 0 })), { code: checkViolation, constraint: 'chat_task_edits_revision_check' });
    const [revOne] = await db().insert(chatTaskEdits).values(edit({ messageId: await freshAnswer(), revisionAfter: 1 })).returning();
    expect(revOne?.revisionAfter).toBe(1);
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ state: 'pending' })), { code: checkViolation, constraint: 'chat_task_edits_state_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ state: 'undone' })), { code: checkViolation, constraint: 'chat_task_edits_undone_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ undoneAt: new Date() })), { code: checkViolation, constraint: 'chat_task_edits_undone_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ title: '' })), { code: checkViolation, constraint: 'chat_task_edits_card_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ changes: [] })), { code: checkViolation, constraint: 'chat_task_edits_card_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ changes: { field: 'title' } })), { code: checkViolation, constraint: 'chat_task_edits_card_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ undoOccurrence: { outcome: 'kept' } })), { code: checkViolation, constraint: 'chat_task_edits_undo_occurrence_check' });
    await expectPostgresRefusal(db().insert(chatTaskEdits).values(edit({ messageId: await freshAnswer(), state: 'undone', undoneAt: new Date(), undoOccurrence: 'kept' })), {
      code: checkViolation,
      constraint: 'chat_task_edits_undo_occurrence_check',
    });
    const [undone] = await db()
      .insert(chatTaskEdits)
      .values(edit({ messageId: await freshAnswer(), state: 'undone', undoneAt: new Date(), undoOccurrence: { outcome: 'kept' } }))
      .returning();
    expect(undone?.state).toBe('undone');
  });

  it('[db:chat-edit-fk] the mark of the Brain actor: one per workspace, only on agents and only known values; an agent named "Brain" coexists with it', async () => {
    const brain = { workspaceId: mine.workspaceId, kind: 'agent' as const, name: 'Brain', systemKey: 'brain' };
    await db().insert(actors).values(brain);
    await expectPostgresRefusal(db().insert(actors).values({ ...brain, name: 'Brain 2' }), { code: uniqueViolation, constraint: 'actors_system_key_unique_idx' });
    await db().insert(actors).values({ workspaceId: mine.workspaceId, kind: 'agent', name: 'Brain' });
    await expectPostgresRefusal(db().insert(actors).values({ workspaceId: mine.workspaceId, kind: 'agent', name: 'Another', systemKey: 'other' }), {
      code: checkViolation,
      constraint: 'actors_system_key_check',
    });
    await db().insert(actors).values({ ...brain, workspaceId: other.workspaceId });
    const brains = await db()
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.systemKey, 'brain'), eq(actors.workspaceId, mine.workspaceId)));
    expect(brains).toHaveLength(1);
  });

  it('[db:chat-edit-fk] the system actor must be an agent (a person carries no mark)', async () => {
    await expectPostgresRefusal(db().update(actors).set({ systemKey: 'brain' }).where(eq(actors.id, mine.actorId)), { code: checkViolation, constraint: 'actors_system_key_check' });
  });
});
