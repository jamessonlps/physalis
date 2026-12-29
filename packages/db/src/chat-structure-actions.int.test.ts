import {
  createBrainChatScope,
  createFolder,
  createList,
  createSpace,
  expectPostgresRefusal,
  insertChatMessage,
  insertDocRow,
  openTestDb,
  PG_ERROR,
  type BrainChatScope,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activity, chatMessages, chatStructureActions, docs, items } from './schema/index.ts';

let testDb: TestDb;
type Scope = BrainChatScope & {
  readonly structureSpaceId: string;
  readonly folderId: string;
  readonly listId: string;
  readonly docId: string;
  readonly activityId: string;
};
let mine: Scope;
let other: Scope;

async function scopeWithStructure(db: TestDb['db']): Promise<Scope> {
  const scope = await createBrainChatScope(db);
  const space = await createSpace(db, { workspaceId: scope.workspaceId });
  const folder = await createFolder(db, { workspaceId: scope.workspaceId, spaceId: space.id });
  const { list } = await createList(db, { workspaceId: scope.workspaceId, spaceId: space.id });
  const { item: doc } = await insertDocRow(db, { workspaceId: scope.workspaceId, authorActorId: scope.actorId, spaceId: space.id });
  const [row] = await db
    .insert(activity)
    .values({ workspaceId: scope.workspaceId, actorId: scope.agentId, operation: 'move_list', itemId: null, before: { id: list.id }, after: { id: list.id }, revision: null })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('activity not stored');
  return { ...scope, structureSpaceId: space.id, folderId: folder.id, listId: list.id, docId: doc.id, activityId: row.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  mine = await scopeWithStructure(testDb.db);
  other = await scopeWithStructure(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

async function freshAnswer(): Promise<string> {
  return (await insertChatMessage(testDb.db, { workspaceId: mine.workspaceId, conversationItemId: mine.conversationId, role: 'assistant' })).id;
}

const PLACE = { spaceId: '019a0000-0000-7000-8000-000000001001', folderId: null, position: 'a0' };

const action = (overrides: Partial<typeof chatStructureActions.$inferInsert> = {}) => ({
  workspaceId: mine.workspaceId,
  messageId: mine.assistantMessageId,
  seq: 1,
  action: 'move_list',
  nodeKind: 'list',
  listId: mine.listId,
  name: 'Shopping',
  before: PLACE,
  after: PLACE,
  activityId: mine.activityId,
  requestedByActorId: mine.actorId,
  ...overrides,
});

describe('[db:brain-structure-actions] the Brain\'s actions on the structure', () => {
  it('[db:brain-structure-actions] the database refuses an answer, node, activity or requester of another workspace, and a question in place of an answer', async () => {
    const refuse = (values: ReturnType<typeof action>, constraint: string) =>
      expectPostgresRefusal(db().insert(chatStructureActions).values(values), { code: foreignKeyViolation, constraint });
    await refuse(action({ messageId: other.assistantMessageId }), 'chat_structure_actions_message_fk');
    await refuse(action({ messageId: mine.userMessageId }), 'chat_structure_actions_message_fk');
    await refuse(action({ listId: other.listId }), 'chat_structure_actions_list_fk');
    await refuse(action({ action: 'move_folder', nodeKind: 'folder', listId: null, folderId: other.folderId }), 'chat_structure_actions_folder_fk');
    await refuse(action({ action: 'move_doc', nodeKind: 'doc', listId: null, docId: other.docId }), 'chat_structure_actions_doc_fk');
    await refuse(action({ action: 'move_doc', nodeKind: 'doc', listId: null, docId: mine.taskId }), 'chat_structure_actions_doc_fk');
    await refuse(action({ action: 'reorder_space', nodeKind: 'space', listId: null, spaceId: other.structureSpaceId }), 'chat_structure_actions_space_fk');
    await refuse(action({ activityId: other.activityId }), 'chat_structure_actions_activity_fk');
    await refuse(action({ requestedByActorId: other.actorId }), 'chat_structure_actions_requested_by_fk');
    const answer = await freshAnswer();
    const rows = await db()
      .insert(chatStructureActions)
      .values([
        action({ messageId: answer, seq: 1 }),
        action({ messageId: answer, seq: 2, action: 'create_folder', nodeKind: 'folder', listId: null, folderId: mine.folderId, before: null }),
        action({ messageId: answer, seq: 3, action: 'move_doc', nodeKind: 'doc', listId: null, docId: mine.docId }),
        action({ messageId: answer, seq: 4, action: 'reorder_space', nodeKind: 'space', listId: null, spaceId: mine.structureSpaceId }),
      ])
      .returning();
    expect(rows.map((row) => [row.seq, row.nodeKind, row.state, row.undoneAt, row.messageRole])).toEqual([
      [1, 'list', 'applied', null, 'assistant'],
      [2, 'folder', 'applied', null, 'assistant'],
      [3, 'doc', 'applied', null, 'assistant'],
      [4, 'space', 'applied', null, 'assistant'],
    ]);
  });

  it('[db:brain-structure-actions] the checks: order 1 to 10 and unique per answer, a known action, the kind coherent with it and exactly its id', async () => {
    const used = action({ messageId: await freshAnswer(), seq: 10 });
    await db().insert(chatStructureActions).values(used);
    const refuse = (values: ReturnType<typeof action>, code: string, constraint: string) =>
      expectPostgresRefusal(db().insert(chatStructureActions).values(values), { code, constraint });
    await refuse({ ...used, name: 'Other' }, uniqueViolation, 'chat_structure_actions_message_seq_unique');
    await refuse(action({ seq: 0 }), checkViolation, 'chat_structure_actions_seq_check');
    await refuse(action({ seq: 11 }), checkViolation, 'chat_structure_actions_seq_check');
    await refuse(action({ action: 'archive_list' }), checkViolation, 'chat_structure_actions_action_check');
    await refuse(action({ nodeKind: 'folder', listId: null, folderId: mine.folderId }), checkViolation, 'chat_structure_actions_node_check');
    await refuse(action({ action: 'move_doc', nodeKind: 'list' }), checkViolation, 'chat_structure_actions_node_check');
    await refuse(action({ folderId: mine.folderId }), checkViolation, 'chat_structure_actions_target_check');
    await refuse(action({ listId: null }), checkViolation, 'chat_structure_actions_target_check');
    await refuse(action({ listId: null, spaceId: mine.structureSpaceId }), checkViolation, 'chat_structure_actions_target_check');
  });

  it('[db:brain-structure-actions] the checks: before only null on creating, after an object, the name, the state and the undo with a date', async () => {
    const refuse = (values: ReturnType<typeof action>, constraint: string) =>
      expectPostgresRefusal(db().insert(chatStructureActions).values(values), { code: checkViolation, constraint });
    await refuse(action({ before: null }), 'chat_structure_actions_places_check');
    await refuse(action({ action: 'create_list', before: PLACE }), 'chat_structure_actions_places_check');
    await refuse(action({ after: ['a0'] }), 'chat_structure_actions_places_check');
    await refuse(action({ name: '' }), 'chat_structure_actions_name_check');
    await refuse(action({ name: 'x'.repeat(501) }), 'chat_structure_actions_name_check');
    await refuse(action({ state: 'pending' }), 'chat_structure_actions_state_check');
    await refuse(action({ state: 'undone' }), 'chat_structure_actions_undone_check');
    await refuse(action({ undoneAt: new Date() }), 'chat_structure_actions_undone_check');
    const [created] = await db()
      .insert(chatStructureActions)
      .values(action({ messageId: await freshAnswer(), action: 'create_list', before: null }))
      .returning();
    expect(created?.before).toBeNull();
    const [undone] = await db().insert(chatStructureActions).values(action({ messageId: await freshAnswer(), state: 'undone', undoneAt: new Date() })).returning();
    expect(undone?.state).toBe('undone');
  });

  it('[db:brain-structure-actions] deleting the doc (the purge) or the answer takes its actions with it, and the other rows stay', async () => {
    const answer = await freshAnswer();
    const { item: doomed } = await insertDocRow(db(), { workspaceId: mine.workspaceId, authorActorId: mine.actorId, spaceId: mine.structureSpaceId });
    await db().insert(chatStructureActions).values(action({ messageId: answer, seq: 1, action: 'move_doc', nodeKind: 'doc', listId: null, docId: doomed.id }));
    await db().insert(chatStructureActions).values(action({ messageId: answer, seq: 2 }));

    await db().transaction(async (tx) => {
      await tx.delete(docs).where(eq(docs.itemId, doomed.id));
      await tx.delete(items).where(eq(items.id, doomed.id));
    });

    const left = await db().select({ seq: chatStructureActions.seq, listId: chatStructureActions.listId }).from(chatStructureActions).where(eq(chatStructureActions.messageId, answer));
    expect(left).toEqual([{ seq: 2, listId: mine.listId }]);

    await db().delete(chatMessages).where(eq(chatMessages.id, answer));
    expect(await db().select().from(chatStructureActions).where(eq(chatStructureActions.messageId, answer))).toEqual([]);
  });
});
