import { BRAIN_ABILITY_GROUPS, type BrainAbilityGroup } from '@physalis/contracts';
import { activity, actors, chatMessages, chatStructureActions, docs, folders, idempotencyKeys, lists, spaces } from '@physalis/db';
import { createChatConversation, createCoreFixture, createUserActor, domainErrorOf, grantAgentSession, holdLock, insertChatMessage, openTestDb, waitFor, waitingSessions, endSession, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, count, eq, isNotNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ChatStructureRequest } from '../domain/chat-structure-actions.ts';

let testDb: TestDb;
let boss: PgBoss;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss) });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the structure undo');
});

const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true } as const;

interface Answer {
  readonly conversationId: string;
  readonly messageId: string;
}

async function streamingAnswer(authorActorId = fx.actorId): Promise<Answer> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId, title: 'Structure' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId, parts: [{ type: 'text', text: 'organize' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

const act = (answer: Answer, seq: number, request: ChatStructureRequest) =>
  core.applyChatStructureAction(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, request, CLOUD);

async function applied(answer: Answer, seq: number, request: ChatStructureRequest) {
  const result = await act(answer, seq, request);
  if (result.kind !== 'applied') throw new Error('the action changed nothing');
  return result.action;
}

const undo = (answer: Answer, actionId: string, idempotencyKey = key(), ctx = fx.ctx) => core.undoChatStructureAction(ctx, answer.conversationId, answer.messageId, actionId, idempotencyKey);

const space = async (name: string) => (await core.createSpace(fx.ctx, { name }, key())).response.id;
const folder = async (spaceId: string, name: string, parentFolderId: string | null = null) => (await core.createFolder(fx.ctx, { spaceId, parentFolderId, name }, key())).response.id;
const list = async (spaceId: string, name: string, folderId: string | null = null) => (await core.createList(fx.ctx, { spaceId, folderId, name }, key())).response.id;
const doc = async (title: string, location: { kind: 'space' | 'folder' | 'list'; id: string }) => (await core.createDoc(fx.ctx, { title, location }, key())).response;
const personMoveList = (listId: string, spaceId: string, folderId: string | null = null) => core.moveList(fx.ctx, listId, { spaceId, folderId, beforeListId: null, afterListId: null }, key());

const listPlace = async (id: string) => (await testDb.db.select({ spaceId: lists.spaceId, folderId: lists.folderId, position: lists.position }).from(lists).where(eq(lists.id, id)))[0];
const folderPlace = async (id: string) =>
  (await testDb.db.select({ spaceId: folders.spaceId, parentFolderId: folders.parentFolderId, position: folders.position }).from(folders).where(eq(folders.id, id)))[0];
const docPlace = async (id: string) => (await testDb.db.select({ spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId, position: docs.position }).from(docs).where(eq(docs.itemId, id)))[0];
const spaceOrder = async (ids: readonly string[]) =>
  (await testDb.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.workspaceId, fx.workspaceId)).orderBy(asc(spaces.position), asc(spaces.id))).map((row) => row.id).filter((id) => ids.includes(id));

async function fingerprint() {
  const [activities] = await testDb.db.select({ n: count() }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
  const rows = await testDb.db.select({ id: chatStructureActions.id, state: chatStructureActions.state }).from(chatStructureActions).where(eq(chatStructureActions.workspaceId, fx.workspaceId)).orderBy(asc(chatStructureActions.id));
  return { activities: activities?.n, rows };
}

async function expectChangedAfter(answer: Answer, actionId: string) {
  const before = await fingerprint();
  expect(await domainErrorOf(undo(answer, actionId))).toEqual({ kind: 'validation', issues: [{ path: ['actionId'], code: 'edit_changed_after' }] });
  expect(await fingerprint()).toEqual(before);
}

const compensations = () =>
  testDb.db
    .select({ actorId: activity.actorId, compensated: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_chat_structure_action'), isNotNull(activity.compensatedActivityId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));

describe('[core:brain-structure-undo] the person undoes a Brain card on the structure', () => {
  it('[core:brain-structure-undo] moves go back to the place and the order, as the person, compensating the Brain activity; the key repeats; an answer already finished works', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const top = await folder(house, 'Construction');
    const sub = await folder(house, 'Bedrooms', top);
    const first = await list(house, 'First');
    const groceries = await list(house, 'Shopping');
    await list(house, 'Third');
    const moving = await doc('Minutes', { kind: 'space', id: house });
    const answer = await streamingAnswer();
    const listBefore = await listPlace(groceries);
    const folderBefore = await folderPlace(sub);
    const docBefore = await docPlace(moving.id);

    const movedList = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: house, folderId: null, beforeListId: null, afterListId: first });
    const acrossSpaces = await applied(answer, 2, { action: 'move_folder', folderId: sub, spaceId: work, parentFolderId: null });
    const movedDoc = await applied(answer, 3, { action: 'move_doc', doc: moving.ref, location: { kind: 'folder', id: top } });
    const reordered = await applied(answer, 4, { action: 'reorder_space', spaceId: work, afterSpaceId: house });
    await testDb.db.update(chatMessages).set({ status: 'done' }).where(eq(chatMessages.id, answer.messageId));

    const requestKey = key();
    const undone = await undo(answer, movedList.actionId, requestKey);
    expect(undone).toEqual({ response: { action: { ...movedList, state: 'undone' } }, replayed: false });
    expect(await undo(answer, movedList.actionId, requestKey)).toEqual({ ...undone, replayed: true });
    expect(await listPlace(groceries)).toEqual(listBefore);
    await undo(answer, acrossSpaces.actionId);
    expect(await folderPlace(sub)).toEqual(folderBefore);
    await undo(answer, movedDoc.actionId);
    expect(await docPlace(moving.id)).toEqual(docBefore);
    expect(await spaceOrder([house, work])).toEqual([work, house]);
    await undo(answer, reordered.actionId);
    expect(await spaceOrder([house, work])).toEqual([house, work]);

    const brain = await testDb.db
      .select({ id: activity.id })
      .from(activity)
      .innerJoin(actors, eq(actors.id, activity.actorId))
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(actors.systemKey, 'brain')))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(await compensations()).toEqual(brain.map((row) => ({ actorId: fx.actorId, compensated: row.id })));
    const before = await fingerprint();
    expect((await undo(answer, movedList.actionId)).response.action.state).toBe('undone');
    expect(await fingerprint()).toEqual(before);
  });

  it('[core:brain-structure-undo] creating archives the folder or the list it made, compensating the Brain activity', async () => {
    const house = await space('Home');
    const answer = await streamingAnswer();
    const created = await applied(answer, 1, { action: 'create_folder', spaceId: house, name: 'Construction' });
    const createdList = await applied(answer, 2, { action: 'create_list', spaceId: house, name: 'Shopping' });
    expect((await undo(answer, created.actionId)).response.action).toEqual({ ...created, state: 'undone', nodeState: 'archived' });
    expect((await undo(answer, createdList.actionId)).response.action).toEqual({ ...createdList, state: 'undone', nodeState: 'archived' });
    expect((await testDb.db.select({ archived: sql<boolean>`${folders.archivedAt} is not null` }).from(folders).where(eq(folders.id, created.nodeId)))[0]?.archived).toBe(true);
    expect((await testDb.db.select({ archived: sql<boolean>`${lists.archivedAt} is not null` }).from(lists).where(eq(lists.id, createdList.nodeId)))[0]?.archived).toBe(true);
    const archives = await testDb.db
      .select({ operation: activity.operation, before: activity.before, compensated: activity.compensatedActivityId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_chat_structure_action')))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(archives.map((row) => [row.before, typeof row.compensated])).toEqual([
      [{ kind: 'folder', id: created.nodeId }, 'string'],
      [{ kind: 'list', id: createdList.nodeId }, 'string'],
    ]);
  });

  it('[core:brain-structure-undo] the node changed after: moved by the person, A to B to A by the Brain, rebalanced, archived, in the trash, under an archived folder', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();

    const byPerson = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    const later = await list(work, 'After');
    await personMoveList(groceries, house);
    await core.moveList(fx.ctx, groceries, { spaceId: work, folderId: null, beforeListId: later, afterListId: null }, key());
    await expectChangedAfter(answer, byPerson.actionId);

    const there = await applied(answer, 2, { action: 'move_list', listId: groceries, spaceId: house, folderId: null });
    await applied(answer, 3, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await expectChangedAfter(answer, there.actionId);

    const rebalanced = await applied(answer, 4, { action: 'move_list', listId: groceries, spaceId: house, folderId: null });
    await testDb.db.update(lists).set({ position: 'zz' }).where(eq(lists.id, groceries));
    await expectChangedAfter(answer, rebalanced.actionId);

    const archived = await applied(answer, 5, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, groceries));
    await expectChangedAfter(answer, archived.actionId);

    const parent = await folder(work, 'Parent');
    const child = await list(house, 'Child');
    const underArchived = await applied(answer, 6, { action: 'move_list', listId: child, spaceId: work, folderId: parent });
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, parent));
    await expectChangedAfter(answer, underArchived.actionId);

    const moving = await doc('Minutes', { kind: 'space', id: house });
    const trashed = await applied(answer, 7, { action: 'move_doc', doc: moving.ref, location: { kind: 'space', id: work } });
    await core.deleteDoc(fx.ctx, moving.ref, key());
    await expectChangedAfter(answer, trashed.actionId);
  });

  it('[core:brain-structure-undo] the place above the node archived after: a doc under an archived list, folder or space, a folder or a list in an archived space; the card has no undo and the undo is refused', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const top = await folder(work, 'Construction');
    const inside = await list(work, 'Inside', top);
    const loose = await list(work, 'Loose');
    const answer = await streamingAnswer();
    const cardOf = async (actionId: string) =>
      (await core.getConversation(fx.ctx, answer.conversationId, {})).messages.find((message) => message.id === answer.messageId)?.structureActions?.find((card) => card.actionId === actionId);

    const inList = await applied(answer, 1, { action: 'move_doc', doc: (await doc('In the list', { kind: 'space', id: house })).ref, location: { kind: 'list', id: loose } });
    const underFolder = await applied(answer, 2, { action: 'move_doc', doc: (await doc('Under the folder', { kind: 'space', id: house })).ref, location: { kind: 'list', id: inside } });
    const inFolder = await applied(answer, 3, { action: 'move_doc', doc: (await doc('In the folder', { kind: 'space', id: house })).ref, location: { kind: 'folder', id: top } });
    const elsewhere = await space('Another');
    const inSpace = await applied(answer, 4, { action: 'move_doc', doc: (await doc('In the space', { kind: 'space', id: house })).ref, location: { kind: 'space', id: elsewhere } });
    const folderMoved = await applied(answer, 5, { action: 'move_folder', folderId: await folder(house, 'Folder'), spaceId: elsewhere, parentFolderId: null });
    const listMoved = await applied(answer, 6, { action: 'move_list', listId: await list(house, 'List'), spaceId: elsewhere, folderId: null });
    for (const card of [inList, underFolder, inFolder, inSpace, folderMoved, listMoved]) expect((await cardOf(card.actionId))?.nodeState).toBe('active');

    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, loose));
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, top));
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, elsewhere));
    for (const card of [inList, underFolder, inFolder, inSpace, folderMoved, listMoved]) {
      expect((await cardOf(card.actionId))?.nodeState).toBe('archived');
      await expectChangedAfter(answer, card.actionId);
    }
  });

  it('[core:brain-structure-undo] the body refuses: the policy of either space changed, the list of before archived, a folder too deep for its old level', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    const policy = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await core.setSpaceAiPolicy(fx.ctx, house, { aiPolicy: 'local_only' }, key());
    await expectChangedAfter(answer, policy.actionId);
    await core.setSpaceAiPolicy(fx.ctx, house, { aiPolicy: 'allowed' }, key());
    await core.setSpaceAiPolicy(fx.ctx, work, { aiPolicy: 'local_only' }, key());
    await expectChangedAfter(answer, policy.actionId);
    await core.setSpaceAiPolicy(fx.ctx, work, { aiPolicy: 'allowed' }, key());

    const origin = await list(house, 'Source');
    const moving = await doc('Minutes', { kind: 'list', id: origin });
    const fromList = await applied(answer, 2, { action: 'move_doc', doc: moving.ref, location: { kind: 'space', id: house } });
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, origin));
    await expectChangedAfter(answer, fromList.actionId);

    const a = await folder(house, 'A');
    const b = await folder(house, 'B', a);
    const tall = await folder(house, 'High', b);
    const deep = await applied(answer, 3, { action: 'move_folder', folderId: tall, spaceId: house, parentFolderId: null });
    const level2 = await folder(house, 'Level 2', tall);
    await folder(house, 'Level 3', level2);
    await expectChangedAfter(answer, deep.actionId);
  });

  it('[core:brain-structure-undo] the neighbors of now: a neighbor of before gone does not stop the move back, which takes the gap', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const first = await list(house, 'First');
    const groceries = await list(house, 'Shopping');
    const third = await list(house, 'Third');
    const answer = await streamingAnswer();
    const card = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, first));
    await personMoveList(third, work);
    await undo(answer, card.actionId);
    expect((await listPlace(groceries))?.spaceId).toBe(house);
  });

  it('[core:brain-structure-undo] a created container with a child, or already archived, stays', async () => {
    const house = await space('Home');
    const answer = await streamingAnswer();
    const withSub = await applied(answer, 1, { action: 'create_folder', spaceId: house, name: 'With subfolder' });
    await folder(house, 'Sub', withSub.nodeId);
    await expectChangedAfter(answer, withSub.actionId);
    const withList = await applied(answer, 2, { action: 'create_folder', spaceId: house, name: 'With list' });
    await list(house, 'Inside', withList.nodeId);
    await expectChangedAfter(answer, withList.actionId);
    const withDoc = await applied(answer, 3, { action: 'create_folder', spaceId: house, name: 'Com doc' });
    await doc('Inside', { kind: 'folder', id: withDoc.nodeId });
    await expectChangedAfter(answer, withDoc.actionId);
    const withTask = await applied(answer, 4, { action: 'create_list', spaceId: house, name: 'With task' });
    await core.createTask(fx.ctx, { listId: withTask.nodeId, title: 'Milk' }, key());
    await expectChangedAfter(answer, withTask.actionId);
    const archivedAlready = await applied(answer, 5, { action: 'create_folder', spaceId: house, name: 'Already archived' });
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, archivedAlready.nodeId));
    await expectChangedAfter(answer, archivedAlready.actionId);
    const archivedChild = await applied(answer, 6, { action: 'create_folder', spaceId: house, name: 'Archived child' });
    const gone = await list(house, 'Archived one', archivedChild.nodeId);
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, gone));
    expect((await undo(answer, archivedChild.actionId)).response.action.state).toBe('undone');
  });

  it('[core:brain-structure-undo] the container of before moved to another space after: the node goes back into it, in the space of now', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const other = await space('Another');
    const parent = await folder(house, 'Parent');
    const groceries = await list(house, 'Shopping', parent);
    const answer = await streamingAnswer();
    const card = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await core.moveFolder(fx.ctx, parent, { spaceId: other, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());
    await undo(answer, card.actionId);
    expect(await listPlace(groceries)).toMatchObject({ spaceId: other, folderId: parent });
  });

  it('[core:brain-structure-undo] another person\'s conversation, the agent, an action of another answer, and the row gone with the doc', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const answer = await streamingAnswer();
    const card = await applied(answer, 1, { action: 'create_list', spaceId: house, name: 'Shopping' });
    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    expect(await domainErrorOf(undo(answer, card.actionId, key(), { ...fx.ctx, actorId: other.id }))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(undo(answer, card.actionId, key(), { ...fx.ctx, actorId: fx.agentActorId }))).toEqual({ kind: 'forbidden' });
    const another = await streamingAnswer();
    expect(await domainErrorOf(undo(another, card.actionId))).toEqual({ kind: 'not_found', resource: 'chat_message' });

    const moving = await doc('Minutes', { kind: 'space', id: house });
    const docCard = await applied(answer, 2, { action: 'move_doc', doc: moving.ref, location: { kind: 'space', id: work } });
    await core.deleteDoc(fx.ctx, moving.ref, key());
    await core.purgeTrashedDoc(fx.ctx, moving.id, key());
    expect(await domainErrorOf(undo(answer, docCard.actionId))).toEqual({ kind: 'not_found', resource: 'chat_message' });
  });
});

describe('[core:brain-ability-guards] the switches guard the Brain writes', () => {
  async function snapshot() {
    const counted = async (table: typeof activity | typeof idempotencyKeys | typeof chatStructureActions) =>
      (await testDb.db.select({ n: count() }).from(table).where(eq(table.workspaceId, fx.workspaceId)))[0]?.n;
    const chatRows = await testDb.db.execute(sql`
      select (select count(*) from chat_task_edits where workspace_id = ${fx.workspaceId})
        + (select count(*) from chat_doc_actions where workspace_id = ${fx.workspaceId}) as n`);
    const places = await testDb.db.execute(sql`
      select string_agg(id::text || position, ',' order by id) as places from lists where workspace_id = ${fx.workspaceId}
      union all select string_agg(id::text || position, ',' order by id) from folders where workspace_id = ${fx.workspaceId}
      union all select string_agg(item_id::text || position, ',' order by item_id) from docs where workspace_id = ${fx.workspaceId}
      union all select string_agg(id::text || coalesce(archived_at::text, '') || coalesce(deleted_at::text, '') || revision::text, ',' order by id) from items where workspace_id = ${fx.workspaceId}`);
    return { activity: await counted(activity), keys: await counted(idempotencyKeys), structure: await counted(chatStructureActions), chat: chatRows.rows, places: places.rows };
  }

  it('[core:brain-ability-guards] each of the thirteen writes is refused with its own group off, brain_ability_off, writing nothing; the writes of the other groups are not stopped by it', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const top = await folder(house, 'Construction');
    const task = (await core.createTask(fx.ctx, { listId: groceries, title: 'Milk' }, key())).response;
    const target = await doc('Minutes', { kind: 'space', id: house });
    const at = (answer: Answer) => ({ conversationId: answer.conversationId, messageId: answer.messageId, seq: 1 });
    const writes: { readonly group: BrainAbilityGroup; readonly run: (answer: Answer) => Promise<unknown> }[] = [
      { group: 'edit_tasks', run: (answer) => core.applyChatTaskEdit(fx.ctx, at(answer), { ref: task.ref, expectedRevision: task.revision, changes: { title: 'Bread' } }, CLOUD) },
      { group: 'attach_files', run: (answer) => core.applyChatTaskAttach(fx.ctx, at(answer), { ref: task.ref, fileRef: 'FILE-1' }, CLOUD) },
      { group: 'edit_docs', run: (answer) => core.applyChatDocEdit(fx.ctx, at(answer), { ref: target.ref, contentMd: 'New text.' }, CLOUD) },
      { group: 'archive_docs', run: (answer) => core.applyChatDocAction(fx.ctx, at(answer), { ref: target.ref, action: 'archive' }, CLOUD) },
      { group: 'archive_docs', run: (answer) => core.applyChatDocAction(fx.ctx, at(answer), { ref: target.ref, action: 'delete' }, CLOUD) },
      { group: 'archive_docs', run: (answer) => core.applyChatDocAction(fx.ctx, at(answer), { ref: target.ref, action: 'restore' }, CLOUD) },
      { group: 'archive_docs', run: (answer) => core.applyChatDocAction(fx.ctx, at(answer), { ref: target.ref, action: 'restore_from_trash' }, CLOUD) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'create_folder', spaceId: house, name: 'New' }) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'create_list', spaceId: house, name: 'New' }) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'move_folder', folderId: top, spaceId: work, parentFolderId: null }) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null }) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'move_doc', doc: target.ref, location: { kind: 'space', id: work } }) },
      { group: 'structure', run: (answer) => act(answer, 1, { action: 'reorder_space', spaceId: work, afterSpaceId: house }) },
    ];
    const OFF = { kind: 'forbidden', code: 'brain_ability_off' };
    for (const group of BRAIN_ABILITY_GROUPS) {
      await core.setBrainAbility(fx.ctx, { group, enabled: false }, key());
      for (const write of writes) {
        const answer = await streamingAnswer();
        if (write.group === group) {
          const before = await snapshot();
          expect(await domainErrorOf(write.run(answer))).toEqual(OFF);
          expect(await snapshot()).toEqual(before);
        } else {
          const outcome = await outcomeOf(write.run(answer));
          expect('error' in outcome ? outcome.error : null).not.toEqual(OFF);
        }
      }
      await core.setBrainAbility(fx.ctx, { group, enabled: true }, key());
    }
  });

  it('[core:brain-ability-guards] a key already written is refused after the group is turned off, not replayed; the undos work with the groups off', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const target = await doc('Minutes', { kind: 'space', id: house });
    const answer = await streamingAnswer();
    const request: ChatStructureRequest = { action: 'move_list', listId: groceries, spaceId: work, folderId: null };
    const card = await applied(answer, 1, request);
    const archived = await core.applyChatDocAction(fx.ctx, { ...answer, seq: 1 }, { ref: target.ref, action: 'archive' }, CLOUD);
    await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, key());
    await core.setBrainAbility(fx.ctx, { group: 'archive_docs', enabled: false }, key());
    expect(await domainErrorOf(act(answer, 1, request))).toEqual({ kind: 'forbidden', code: 'brain_ability_off' });

    expect((await undo(answer, card.actionId)).response.action.state).toBe('undone');
    expect((await core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, archived.action.actionId, key())).response.action.state).toBe('undone');
  });
});

async function inOrder<First, Second>(first: () => Promise<First>, second: () => Promise<Second>, lock = sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${fx.workspaceId}`}::text, 0))`): Promise<[First, Second]> {
  const held = await holdLock(testDb.db, (tx) => tx.execute(lock));
  const waiting = async () => (await waitingSessions(testDb.pool, 'advisory')) + (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple'));
  const firstRun = first();
  await waitFor(async () => (await waiting()) >= 1, { timeoutMs: 10_000, description: 'the first write to wait for the lock' });
  const secondRun = second();
  await waitFor(async () => (await waiting()) >= 2, { timeoutMs: 10_000, description: 'the second write to wait for the lock' });
  await held.release();
  return Promise.all([firstRun, secondRun]);
}

async function outcomeOf<Response>(promise: Promise<Response>): Promise<{ response: Response } | { error: unknown }> {
  try {
    return { response: await promise };
  } catch (error) {
    if (error instanceof DomainFailure) return { error: error.error };
    throw error;
  }
}

describe('[core:brain-structure-concurrency] the races of the Brain structure writes', () => {
  it('[core:brain-structure-concurrency] turning the group off against a Brain write, with a settings row: whoever locks first wins', async () => {
    for (const brainFirst of [true, false]) {
      fx = await createCoreFixture(testDb.db, `Workspace of the switch in parallel ${String(brainFirst)}`);
      const house = await space('Home');
      const work = await space('Work');
      const groceries = await list(house, 'Shopping');
      await core.setBrainAbility(fx.ctx, { group: 'edit_tasks', enabled: false }, key());
      const answer = await streamingAnswer();
      const brain = () => outcomeOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null }));
      const turnOff = () => outcomeOf(core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, key()));
      const lock = sql`select 1 from ai_settings where workspace_id = ${fx.workspaceId} for update`;
      const [brainOutcome, offOutcome] = brainFirst ? await inOrder(brain, turnOff, lock) : await inOrder(turnOff, brain, lock).then(([off, write]) => [write, off] as const);
      expect('response' in offOutcome).toBe(true);
      if (brainFirst) {
        expect(brainOutcome).toMatchObject({ response: { kind: 'applied' } });
        expect((await listPlace(groceries))?.spaceId).toBe(work);
      } else {
        expect(brainOutcome).toEqual({ error: { kind: 'forbidden', code: 'brain_ability_off' } });
        expect((await listPlace(groceries))?.spaceId).toBe(house);
      }
    }
  }, 120_000);

  it('[core:brain-structure-concurrency] without a settings row the Brain read comes first: turned off while the write waits, the write is recorded', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${fx.workspaceId}`}::text, 0))`));
    const brain = outcomeOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null }));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= 1, { timeoutMs: 10_000, description: 'the Brain write to wait for the structural lock' });
    expect((await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, key())).response.brainAbilities.structure).toBe(false);
    await held.release();
    expect(await brain).toMatchObject({ response: { kind: 'applied' } });
    expect((await listPlace(groceries))?.spaceId).toBe(work);
  });

  it('[core:brain-structure-concurrency] a double click on Undo: the first undoes, the second returns the same without a second activity', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    const card = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    const [first, second] = await inOrder(
      () => outcomeOf(undo(answer, card.actionId)),
      () => outcomeOf(undo(answer, card.actionId)),
    );
    expect(first).toMatchObject({ response: { response: { action: { state: 'undone' } } } });
    expect(second).toMatchObject({ response: { response: { action: { state: 'undone' } } } });
    expect(await compensations()).toHaveLength(1);
  });

  it('[core:brain-structure-concurrency] the Brain and the person move the same node, in both orders', async () => {
    for (const brainFirst of [true, false]) {
      fx = await createCoreFixture(testDb.db, `Workspace of the Brain and of the person ${String(brainFirst)}`);
      const house = await space('Home');
      const work = await space('Work');
      const other = await space('Another');
      const groceries = await list(house, 'Shopping');
      const answer = await streamingAnswer();
      const brain = () => outcomeOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null }));
      const person = () => outcomeOf(personMoveList(groceries, other));
      const [brainOutcome, personOutcome] = brainFirst ? await inOrder(brain, person) : await inOrder(person, brain).then(([p, b]) => [b, p] as const);
      expect('response' in personOutcome).toBe(true);
      if (!('response' in brainOutcome) || brainOutcome.response.kind !== 'applied') throw new Error('the Brain move should be applied');
      const card = brainOutcome.response.action;
      if (brainFirst) {
        expect((await listPlace(groceries))?.spaceId).toBe(other);
        await expectChangedAfter(answer, card.actionId);
      } else {
        expect([card.from, card.to]).toEqual([['Another'], ['Work']]);
        await undo(answer, card.actionId);
        expect((await listPlace(groceries))?.spaceId).toBe(other);
      }
    }
  }, 120_000);

  it('[core:brain-structure-concurrency] the MCP session undo against a Brain write on the same node, in both orders', async () => {
    for (const undoFirst of [true, false]) {
      fx = await createCoreFixture(testDb.db, `Workspace of session undo ${String(undoFirst)}`);
      const house = await space('Home');
      const work = await space('Work');
      const other = await space('Another');
      const groceries = await list(house, 'Shopping');
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      await core.agentMoveList(grant.ctx, groceries, { spaceId: work, folderId: null }, key());
      await endSession(core, fx.ctx, grant.sessionId);
      const answer = await streamingAnswer();
      const sessionUndo = () => outcomeOf(core.undoAgentSession(fx.ctx, grant.sessionId, key()));
      const brain = () => outcomeOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: other, folderId: null }));
      const [undoOutcome, brainOutcome] = undoFirst ? await inOrder(sessionUndo, brain) : await inOrder(brain, sessionUndo).then(([b, u]) => [u, b] as const);
      expect('response' in undoOutcome).toBe(true);
      if (!('response' in brainOutcome) || brainOutcome.response.kind !== 'applied') throw new Error('the Brain move should be applied');
      expect((await listPlace(groceries))?.spaceId).toBe(other);
      expect(brainOutcome.response.action.from).toEqual(undoFirst ? ['Home'] : ['Work']);
    }
  }, 120_000);

  it('[core:brain-structure-concurrency] two cards of the same node undone in order go back; in the reverse order the older one changed after', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const other = await space('Another');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    const ab = await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    const bc = await applied(answer, 2, { action: 'move_list', listId: groceries, spaceId: other, folderId: null });
    await undo(answer, bc.actionId);
    expect((await listPlace(groceries))?.spaceId).toBe(work);
    await undo(answer, ab.actionId);
    expect((await listPlace(groceries))?.spaceId).toBe(house);

    const again = await streamingAnswer();
    const ab2 = await applied(again, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    await applied(again, 2, { action: 'move_list', listId: groceries, spaceId: other, folderId: null });
    await expectChangedAfter(again, ab2.actionId);
  });
});
