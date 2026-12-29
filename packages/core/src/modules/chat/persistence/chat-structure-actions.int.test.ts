import type { ChatListDocsInput } from '@physalis/contracts';
import { activity, actors, agentSessions, chatMessages, chatStructureActions, docs, folders, idempotencyKeys, lists, spaces, statuses } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createChatConversation, createCoreFixture, createUserActor, domainErrorOf, insertChatMessage, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';
import { purgeExpiredTrashDocs } from '../../docs/persistence/doc-trash.ts';
import type { ChatStructureRequest } from '../domain/chat-structure-actions.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let boss: PgBoss;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Structure workspace by the Brain');
});

const ANY_TEXT: unknown = expect.any(String);
const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true } as const;
const LOCAL = { hideLocalOnly: false } as const;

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

const act = (answer: Answer, seq: number, request: ChatStructureRequest, options: { readonly hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatStructureAction(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, request, options);

async function applied(answer: Answer, seq: number, request: ChatStructureRequest, options: { readonly hideLocalOnly: boolean } = CLOUD) {
  const result = await act(answer, seq, request, options);
  if (result.kind !== 'applied') throw new Error('the action changed nothing');
  return result.action;
}

const space = async (name: string) => (await core.createSpace(fx.ctx, { name }, key())).response.id;
const folder = async (spaceId: string, name: string, parentFolderId: string | null = null) => (await core.createFolder(fx.ctx, { spaceId, parentFolderId, name }, key())).response.id;
const list = async (spaceId: string, name: string, folderId: string | null = null) => (await core.createList(fx.ctx, { spaceId, folderId, name }, key())).response.id;
const doc = async (title: string, location: { kind: 'space' | 'folder' | 'list'; id: string }) => (await core.createDoc(fx.ctx, { title, location }, key())).response;
const localOnly = async (spaceId: string) => core.setSpaceAiPolicy(fx.ctx, spaceId, { aiPolicy: 'local_only' }, key());
const brainId = async () => (await testDb.db.select({ id: actors.id }).from(actors).where(and(eq(actors.workspaceId, fx.workspaceId), eq(actors.systemKey, 'brain'))))[0]?.id;

const STRUCTURE_OPERATIONS = ['create_folder', 'create_list', 'move_folder', 'move_list', 'move_doc', 'reorder_space'];
const structureActivities = () =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, itemId: activity.itemId, before: activity.before, after: activity.after, sessionId: activity.sessionId, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, STRUCTURE_OPERATIONS)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
const rowsOf = (messageId: string) =>
  testDb.db
    .select({ seq: chatStructureActions.seq, action: chatStructureActions.action, nodeKind: chatStructureActions.nodeKind, name: chatStructureActions.name, by: chatStructureActions.requestedByActorId, before: chatStructureActions.before, after: chatStructureActions.after })
    .from(chatStructureActions)
    .where(eq(chatStructureActions.messageId, messageId))
    .orderBy(asc(chatStructureActions.seq));

async function fingerprint() {
  const counted = async (table: typeof activity | typeof idempotencyKeys | typeof chatStructureActions) =>
    (await testDb.db.select({ n: count() }).from(table).where(eq(table.workspaceId, fx.workspaceId)))[0]?.n;
  const places = await testDb.db.execute(sql`
    select string_agg(id::text || ':' || coalesce(parent_folder_id::text, '') || ':' || space_id::text || ':' || position, ',' order by id) as places from folders where workspace_id = ${fx.workspaceId}
    union all select string_agg(id::text || ':' || coalesce(folder_id::text, '') || ':' || space_id::text || ':' || position, ',' order by id) from lists where workspace_id = ${fx.workspaceId}
    union all select string_agg(item_id::text || ':' || coalesce(space_id::text, folder_id::text, list_id::text) || ':' || position, ',' order by item_id) from docs where workspace_id = ${fx.workspaceId}
    union all select string_agg(id::text || ':' || position, ',' order by id) from spaces where workspace_id = ${fx.workspaceId}`);
  return { activity: await counted(activity), keys: await counted(idempotencyKeys), rows: await counted(chatStructureActions), places: places.rows };
}

describe('[core:brain-structure-actions] the Brain creates and moves the structure', () => {
  it('[core:brain-structure-actions] create a folder, a subfolder and a list with the default statuses, as the Brain, one row and one card each', async () => {
    const house = await space('Home');
    const answer = await streamingAnswer();

    const created = await applied(answer, 1, { action: 'create_folder', spaceId: house, name: 'Construction' });
    expect(created).toEqual({
      actionId: ANY_TEXT,
      action: 'create_folder',
      nodeKind: 'folder',
      nodeId: ANY_TEXT,
      ref: null,
      name: 'Construction',
      from: null,
      to: ['Home'],
      reordered: false,
      state: 'applied',
      nodeState: 'active',
    });
    const sub = await applied(answer, 2, { action: 'create_folder', spaceId: house, parentFolderId: created.nodeId, name: 'Bedrooms' });
    expect(sub.to).toEqual(['Home', 'Construction']);
    const newList = await applied(answer, 3, { action: 'create_list', spaceId: house, folderId: sub.nodeId, name: 'Painting' });
    expect([newList.nodeKind, newList.to]).toEqual(['list', ['Home', 'Construction', 'Bedrooms']]);

    const [subRow] = await testDb.db.select({ parent: folders.parentFolderId, path: folders.pathIds }).from(folders).where(eq(folders.id, sub.nodeId));
    expect(subRow).toEqual({ parent: created.nodeId, path: [created.nodeId, sub.nodeId] });
    const listStatuses = await testDb.db.select({ name: statuses.name }).from(statuses).where(eq(statuses.listId, newList.nodeId)).orderBy(asc(statuses.position));
    expect(listStatuses.map((status) => status.name)).toEqual(['To do', 'In progress', 'Done']);

    const brain = await brainId();
    const activities = await structureActivities();
    expect(activities.map((row) => [row.operation, row.actorId, row.itemId, row.before, row.sessionId])).toEqual([
      ['create_folder', brain, null, null, null],
      ['create_folder', brain, null, null, null],
      ['create_list', brain, null, null, null],
    ]);
    await core.createFolder(fx.ctx, { spaceId: house, parentFolderId: null, name: 'From the person' }, key());
    const person = (await structureActivities()).at(-1);
    expect(Object.keys(z(activities[0]?.after)).sort()).toEqual(Object.keys(z(person?.after)).sort());
    expect((await rowsOf(answer.messageId)).map((row) => [row.seq, row.action, row.nodeKind, row.name, row.by, row.before])).toEqual([
      [1, 'create_folder', 'folder', 'Construction', fx.actorId, null],
      [2, 'create_folder', 'folder', 'Bedrooms', fx.actorId, null],
      [3, 'create_list', 'list', 'Painting', fx.actorId, null],
    ]);
  });

  it('[core:brain-structure-actions] move a folder with its subtree between spaces and into another folder, a list, a doc by refs and reorder a space', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const top = await folder(house, 'Construction');
    const sub = await folder(house, 'Bedrooms', top);
    const inSub = await list(house, 'Painting', sub);
    const target = await folder(work, 'Projects');
    const groceries = await list(house, 'Shopping');
    const first = await doc('First', { kind: 'folder', id: target });
    const second = await doc('Second', { kind: 'folder', id: target });
    const moving = await doc('Minutes', { kind: 'space', id: house });
    const answer = await streamingAnswer();

    const acrossSpaces = await applied(answer, 1, { action: 'move_folder', folderId: top, spaceId: work, parentFolderId: null });
    expect([acrossSpaces.from, acrossSpaces.to, acrossSpaces.reordered]).toEqual([['Home'], ['Work'], false]);
    const moved = await testDb.db.select({ id: folders.id, spaceId: folders.spaceId }).from(folders).where(inArray(folders.id, [top, sub]));
    expect(moved.map((row) => row.spaceId)).toEqual([work, work]);
    expect((await testDb.db.select({ spaceId: lists.spaceId }).from(lists).where(eq(lists.id, inSub)))[0]?.spaceId).toBe(work);

    const intoFolder = await applied(answer, 2, { action: 'move_folder', folderId: top, spaceId: work, parentFolderId: target });
    expect([intoFolder.from, intoFolder.to]).toEqual([['Work'], ['Work', 'Projects']]);
    const movedList = await applied(answer, 3, { action: 'move_list', listId: groceries, spaceId: work, folderId: target });
    expect([movedList.nodeKind, movedList.name, movedList.to]).toEqual(['list', 'Shopping', ['Work', 'Projects']]);
    const movedDoc = await applied(answer, 4, { action: 'move_doc', doc: moving.ref, location: { kind: 'folder', id: target }, beforeDoc: first.ref, afterDoc: second.ref });
    expect([movedDoc.nodeKind, movedDoc.ref, movedDoc.name, movedDoc.from, movedDoc.to]).toEqual(['doc', moving.ref, 'Minutes', ['Home'], ['Work', 'Projects']]);
    const order = await core.listDocsInState(fx.ctx, { folderId: target, limit: 10 }, 'active', 'manual');
    expect(order.items.map((item) => item.ref)).toEqual([first.ref, moving.ref, second.ref]);
    const reordered = await applied(answer, 5, { action: 'reorder_space', spaceId: work, afterSpaceId: house });
    expect([reordered.nodeKind, reordered.from, reordered.to, reordered.reordered]).toEqual(['space', null, null, true]);
    const ordered = await testDb.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.workspaceId, fx.workspaceId), inArray(spaces.id, [house, work]))).orderBy(asc(spaces.position));
    expect(ordered.map((row) => row.id)).toEqual([work, house]);

    const brain = await brainId();
    const activities = (await structureActivities()).filter((row) => row.actorId === brain);
    expect(activities.map((row) => [row.operation, row.itemId, row.sessionId, row.revision])).toEqual([
      ['move_folder', null, null, null],
      ['move_folder', null, null, null],
      ['move_list', null, null, null],
      ['move_doc', moving.id, null, null],
      ['reorder_space', null, null, null],
    ]);
    expect(z(activities[0]?.after)['id']).toBe(top);
    await core.moveList(fx.ctx, groceries, { spaceId: house, folderId: null, beforeListId: null, afterListId: null }, key());
    const person = (await structureActivities()).at(-1);
    expect(Object.keys(z(activities[2]?.before)).sort()).toEqual(Object.keys(z(person?.before)).sort());
    expect(Object.keys(z(activities[2]?.after)).sort()).toEqual(Object.keys(z(person?.after)).sort());
    const rows = await rowsOf(answer.messageId);
    expect(rows.map((row) => [row.action, row.nodeKind, row.name])).toEqual([
      ['move_folder', 'folder', 'Construction'],
      ['move_folder', 'folder', 'Construction'],
      ['move_list', 'list', 'Shopping'],
      ['move_doc', 'doc', 'Minutes'],
      ['reorder_space', 'space', 'Work'],
    ]);
    expect(rows[0]?.before).toEqual({ container: { kind: 'space', id: house }, spaceId: house, position: ANY_TEXT });
    expect(rows[4]?.before).toEqual({ container: null, spaceId: work, position: ANY_TEXT });
    expect(await testDb.db.select().from(agentSessions)).toEqual([]);
  });

  it('[core:brain-structure-actions] the same place and order write nothing; the key repeats, another request or another model is idempotency', async () => {
    const house = await space('Home');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    const before = await fingerprint();
    expect(await act(answer, 1, { action: 'move_list', listId: groceries, spaceId: house, folderId: null })).toEqual({ kind: 'unchanged', name: 'Shopping' });
    expect(await act(answer, 2, { action: 'reorder_space', spaceId: house })).toEqual({ kind: 'unchanged', name: 'Home' });
    expect((await fingerprint()).activity).toBe(before.activity);
    expect((await fingerprint()).rows).toBe(0);

    const work = await space('Work');
    const request: ChatStructureRequest = { action: 'move_list', listId: groceries, spaceId: work, folderId: null };
    const first = await act(answer, 3, request);
    expect(await act(answer, 3, request)).toEqual(first);
    expect(await domainErrorOf(act(answer, 3, { ...request, spaceId: house }))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(act(answer, 3, request, LOCAL))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await rowsOf(answer.messageId)).toHaveLength(1);
  });

  it('[core:brain-structure-actions] the body refusals, the answer that no longer runs, another person and the agent, without writing', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const top = await folder(house, 'Construction');
    const sub = await folder(house, 'Bedrooms', top);
    let deep = sub;
    for (const name of ['N3', 'N4']) deep = await folder(house, name, deep);
    const target = await folder(work, 'Projects');
    const inTarget = await doc('At the destination', { kind: 'folder', id: target });
    const elsewhere = await doc('In other place', { kind: 'space', id: house });
    const moving = await doc('Minutes', { kind: 'space', id: house });
    const answer = await streamingAnswer();
    const before = await fingerprint();

    expect(await domainErrorOf(act(answer, 1, { action: 'move_folder', folderId: top, spaceId: house, parentFolderId: sub }))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_cycle' }] });
    expect(await domainErrorOf(act(answer, 2, { action: 'create_folder', spaceId: house, parentFolderId: deep, name: 'N5' }))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_too_deep' }] });
    expect(await domainErrorOf(act(answer, 3, { action: 'create_folder', spaceId: work, parentFolderId: top, name: 'Outside' }))).toMatchObject({ kind: 'validation', issues: [{ code: 'folder_outside_space' }] });
    expect(await domainErrorOf(act(answer, 4, { action: 'move_folder', folderId: target, spaceId: work, parentFolderId: null, beforeFolderId: top }))).toMatchObject({ kind: 'conflict', reason: 'order' });
    expect(await domainErrorOf(act(answer, 5, { action: 'move_doc', doc: moving.ref, location: { kind: 'folder', id: target }, beforeDoc: elsewhere.ref }))).toMatchObject({ kind: 'conflict', reason: 'order' });
    expect(await domainErrorOf(act(answer, 6, { action: 'move_doc', doc: 'DOC-9999', location: { kind: 'folder', id: target } }))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(act(answer, 7, { action: 'move_list', listId: randomUUID(), spaceId: house, folderId: null }))).toMatchObject({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(act(answer, 8, { action: 'move_folder', folderId: top, spaceId: randomUUID(), parentFolderId: null }))).toEqual({ kind: 'not_found', resource: 'space' });

    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const someoneElse = await streamingAnswer(other.id);
    expect(await domainErrorOf(act(someoneElse, 1, { action: 'create_folder', spaceId: house, name: 'X' }))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(
      await domainErrorOf(core.applyChatStructureAction({ ...fx.ctx, actorId: fx.agentActorId }, { ...answer, seq: 9 }, { action: 'create_folder', spaceId: house, name: 'X' }, CLOUD)),
    ).toEqual({ kind: 'forbidden' });
    await testDb.db.update(chatMessages).set({ status: 'done' }).where(eq(chatMessages.id, answer.messageId));
    expect(await domainErrorOf(act(answer, 10, { action: 'create_folder', spaceId: house, name: 'X' }))).toEqual({ kind: 'not_found', resource: 'chat_message' });

    const after = await fingerprint();
    expect({ ...after, keys: before.keys }).toEqual({ ...before, activity: before.activity });
    expect(inTarget.ref).not.toBe(moving.ref);
  });

  it('[core:brain-structure-actions] the reindexing is the person\'s: the moved list enqueues its tasks, and its docs across spaces', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const task = (await core.createTask(fx.ctx, { listId: groceries, title: 'Milk' }, key())).response;
    const listDoc = await doc('List doc', { kind: 'list', id: groceries });
    await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
    const answer = await streamingAnswer();
    await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    const queued = await testDb.pool.query<{ key: string }>(`SELECT singleton_key AS key FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created'`);
    expect(queued.rows.map((row) => row.key).sort()).toEqual([task.id, listDoc.id].sort());
  });

  it('[core:brain-structure-actions] the span chat_edit.apply carries no name of a node', async () => {
    const house = await space('Home Zephyrus');
    const answer = await streamingAnswer();
    exporter.reset();
    await applied(answer, 1, { action: 'create_folder', spaceId: house, name: 'Folder Zephyrus' });
    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'chat_edit.apply');
    expect(spans).toHaveLength(1);
    for (const span of spans) {
      expect(span.attributes).toMatchObject({ workspace_id: fx.workspaceId, feature: 'chat', 'chat.outcome': 'applied' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      expect(JSON.stringify({ attributes: span.attributes, events: span.events })).not.toContain('Zephyrus');
    }
  });

  it('[core:brain-structure-actions] the card reread: from the table without the part, the state and the names of now, the history notes, the export, a doc in the trash and then purged', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const moving = await doc('Secret minutes', { kind: 'space', id: house });
    const groceries = await list(house, 'Shopping');
    const conversationId = (await core.createConversation(fx.ctx, {}, key())).response.id;
    const cloud = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
    const turn = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: 'organize', context: [], ...cloud });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    const answer = { conversationId, messageId: turn.assistantMessageId };
    const docCard = await applied(answer, 1, { action: 'move_doc', doc: moving.ref, location: { kind: 'space', id: work } });
    const listCard = await applied(answer, 2, { action: 'move_list', listId: groceries, spaceId: work, folderId: null });
    const created = await applied(answer, 3, { action: 'create_folder', spaceId: house, name: 'Construction' });
    const read = async () => (await core.getConversation(fx.ctx, conversationId, {})).messages.find((message) => message.id === answer.messageId);
    expect((await read())?.structureActions).toEqual([docCard, listCard, created]);

    await core.finishChatTurn(fx.ctx, conversationId, answer.messageId, {
      status: 'done',
      parts: [{ type: 'text', text: 'Done.' }, { type: 'structure_action', ...docCard }, { type: 'structure_action', ...listCard }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });
    await core.undoChatStructureAction(fx.ctx, conversationId, answer.messageId, created.actionId, key());
    await core.renameSpace(fx.ctx, work, { name: 'Office' }, key());
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, groceries));
    const cards = (await read())?.structureActions ?? [];
    expect(cards.map((card) => [card.name, card.from, card.to, card.nodeState, card.state])).toEqual([
      ['Secret minutes', ['Home'], ['Office'], 'active', 'applied'],
      ['Shopping', ['Home'], ['Office'], 'archived', 'applied'],
      ['Construction', null, ['Home'], 'archived', 'undone'],
    ]);

    const next = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: 'and now?', context: [], ...cloud });
    if (next.kind !== 'started') throw new Error('the turn should start');
    expect(next.history.at(-1)?.text).toBe(
      [
        'Done.',
        [
          '[Brain action on the structure: moved doc "Secret minutes" from Home to Office.]',
          '[Brain action on the structure: moved list "Shopping" from Home to Office.]',
          '[Brain action on the structure: created folder "Construction" in Home; undone by the person.]',
        ].join('\n'),
      ].join('\n\n'),
    );
    await core.finishChatTurn(fx.ctx, conversationId, next.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Ok.' }], usageId: null, traceId: null, errorCode: null });
    const exported = await core.exportChatConversation(fx.ctx, conversationId, { format: 'md' });
    expect(exported.markdown).toContain('_Brain action: Moved list Shopping from Home to Office._');
    expect(exported.markdown).toContain('_Brain action: Created folder Construction in Home (undone)._');

    await core.deleteDoc(fx.ctx, moving.ref, key());
    expect((await read())?.structureActions?.[0]?.nodeState).toBe('trash');
    await core.purgeTrashedDoc(fx.ctx, moving.id, key());
    const gone = (await read())?.structureActions ?? [];
    expect(gone.map((card) => [card.name, card.nodeState, card.ref])).toEqual([
      ['Shopping', 'archived', null],
      ['Construction', 'archived', null],
      [moving.ref, 'gone', moving.ref],
    ]);
    const [stored] = await testDb.db.select({ parts: chatMessages.parts }).from(chatMessages).where(eq(chatMessages.id, answer.messageId));
    expect(JSON.stringify(stored?.parts)).not.toContain('Secret minutes');
    expect(await rowsOf(answer.messageId)).toHaveLength(2);
    await testDb.db.delete(chatStructureActions).where(eq(chatStructureActions.id, listCard.actionId));
    const orphan = (await read())?.structureActions ?? [];
    expect(orphan.map((card) => [card.name, card.nodeState, card.ref])).toEqual([
      ['Construction', 'archived', null],
      [moving.ref, 'gone', moving.ref],
      ['Shopping', 'gone', null],
    ]);
  });

  it('[core:brain-structure-actions] the purge by the trash expiry also leaves only the ref', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const moving = await doc('old Draft', { kind: 'space', id: house });
    const answer = await streamingAnswer();
    const card = await applied(answer, 1, { action: 'move_doc', doc: moving.ref, location: { kind: 'space', id: work } });
    await testDb.db.update(chatMessages).set({ parts: [{ type: 'structure_action', ...card }] }).where(eq(chatMessages.id, answer.messageId));
    await core.deleteDoc(fx.ctx, moving.ref, key());
    await testDb.db.execute(sql`update items set deleted_at = now() - interval '31 days' where id = ${moving.id}`);
    expect(await purgeExpiredTrashDocs(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 1 });
    const [stored] = await testDb.db.select({ parts: chatMessages.parts }).from(chatMessages).where(eq(chatMessages.id, answer.messageId));
    expect(stored?.parts).toEqual([{ type: 'structure_action', ...card, name: moving.ref, nodeState: 'gone' }]);
  });

  it('[core:brain-structure-actions] ten writes in one answer adding tasks, docs and structure: each table limits its own order', async () => {
    const house = await space('Home');
    const answer = await streamingAnswer();
    for (let seq = 1; seq <= 10; seq += 1) await applied(answer, seq, { action: 'create_list', spaceId: house, name: `List ${String(seq)}` });
    expect(await rowsOf(answer.messageId)).toHaveLength(10);
    expect(await domainErrorOf(act(answer, 11, { action: 'create_list', spaceId: house, name: 'Too many' }))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:brain-structure-local-only] the Brain never organizes a "Local only" space', () => {
  it('[core:brain-structure-local-only] a cloud model: not_found of what was named; a local one: forbidden; at the origin, the destination, creating and the neighbor of a reorder', async () => {
    const house = await space('Home');
    const secret = await space('Secret');
    const inSecret = await folder(secret, 'Vault');
    const secretList = await list(secret, 'Passwords');
    const secretDoc = await doc('Journal', { kind: 'space', id: secret });
    const groceries = await list(house, 'Shopping');
    const top = await folder(house, 'Construction');
    await localOnly(secret);
    const answer = await streamingAnswer();
    const before = await fingerprint();

    expect(await domainErrorOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: secret, folderId: null }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(act(answer, 1, { action: 'move_list', listId: groceries, spaceId: secret, folderId: null }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 2, { action: 'move_folder', folderId: top, spaceId: secret, parentFolderId: inSecret }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(act(answer, 3, { action: 'move_doc', doc: (await doc('Minutes', { kind: 'space', id: house })).ref, location: { kind: 'folder', id: inSecret } }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(act(answer, 4, { action: 'move_list', listId: secretList, spaceId: house, folderId: null }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(act(answer, 4, { action: 'move_list', listId: secretList, spaceId: house, folderId: null }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 5, { action: 'move_folder', folderId: inSecret, spaceId: house, parentFolderId: null }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 6, { action: 'move_doc', doc: secretDoc.ref, location: { kind: 'space', id: house } }))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(act(answer, 6, { action: 'move_doc', doc: secretDoc.ref, location: { kind: 'space', id: house } }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 7, { action: 'create_folder', spaceId: secret, name: 'X' }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(act(answer, 7, { action: 'create_list', spaceId: secret, folderId: inSecret, name: 'X' }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 8, { action: 'create_folder', spaceId: house, parentFolderId: inSecret, name: 'X' }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(act(answer, 8, { action: 'create_folder', spaceId: secret, parentFolderId: top, name: 'X' }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 9, { action: 'reorder_space', spaceId: secret }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(act(answer, 9, { action: 'reorder_space', spaceId: secret }, LOCAL))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(act(answer, 10, { action: 'reorder_space', spaceId: house, beforeSpaceId: secret }))).toMatchObject({ kind: 'conflict', reason: 'order' });
    expect(await domainErrorOf(act(answer, 10, { action: 'reorder_space', spaceId: house, beforeSpaceId: secret }, LOCAL))).toMatchObject({ kind: 'conflict', reason: 'order' });

    const after = await fingerprint();
    expect([after.rows, after.places[3]]).toEqual([before.rows, before.places[3]]);
    expect(after.places.slice(0, 2)).toEqual(before.places.slice(0, 2));
  });

  it('[core:brain-structure-local-only] between two allowed spaces the move works with either model', async () => {
    const house = await space('Home');
    const work = await space('Work');
    const groceries = await list(house, 'Shopping');
    const answer = await streamingAnswer();
    expect((await applied(answer, 1, { action: 'move_list', listId: groceries, spaceId: work, folderId: null }, LOCAL)).to).toEqual(['Work']);
    expect((await applied(answer, 2, { action: 'move_list', listId: groceries, spaceId: house, folderId: null })).to).toEqual(['Home']);
  });
});

describe('[core:brain-tree-read] the tree and the docs the Brain reads', () => {
  it('[core:brain-tree-read] list_hierarchy: sidebar order, subfolders, paths, nothing archived, no "Local only" for a cloud model, marked for a local one', async () => {
    await testDb.db.update(spaces).set({ archivedAt: sql`now()` }).where(eq(spaces.id, fx.spaceId));
    const house = await space('Home');
    const secret = await space('Secret');
    const top = await folder(house, 'Construction');
    const sub = await folder(house, 'Bedrooms', top);
    await list(house, 'Painting', sub);
    await list(house, 'Shopping');
    const gone = await folder(house, 'Old');
    await list(house, 'In the old', gone);
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, gone));
    await list(secret, 'Passwords');
    await localOnly(secret);

    const cloud = await core.listChatHierarchy(fx.ctx, CLOUD);
    expect(cloud.truncated).toBe(false);
    expect(cloud.nodes.map((node) => [node.kind, node.path, node.localOnly ?? false])).toEqual([
      ['space', ['Home'], false],
      ['folder', ['Home', 'Construction'], false],
      ['folder', ['Home', 'Construction', 'Bedrooms'], false],
      ['list', ['Home', 'Construction', 'Bedrooms', 'Painting'], false],
      ['list', ['Home', 'Shopping'], false],
    ]);
    expect(cloud.nodes[1]).toEqual({ kind: 'folder', id: top, spaceId: house, name: 'Construction', path: ['Home', 'Construction'] });
    const local = await core.listChatHierarchy(fx.ctx, LOCAL);
    expect(local.nodes.slice(-2).map((node) => [node.kind, node.path, node.localOnly ?? false])).toEqual([
      ['space', ['Secret'], true],
      ['list', ['Secret', 'Passwords'], true],
    ]);
    const mcp = await core.listHierarchyInScope(fx.ctx);
    expect(Object.keys(mcp.nodes[1] ?? {}).sort()).toEqual(['id', 'kind', 'name', 'parentFolderId', 'spaceId']);
  });

  it('[core:brain-tree-read] list_hierarchy cuts at the cap and says so', async () => {
    const values = Array.from({ length: 301 }, (_, index) => ({ workspaceId: fx.workspaceId, name: `Space ${String(index)}`, position: `b${String(index).padStart(4, '0')}` }));
    await testDb.db.insert(spaces).values(values);
    const tree = await core.listChatHierarchy(fx.ctx, CLOUD);
    expect([tree.nodes.length, tree.truncated]).toEqual([300, true]);
  });

  it('[core:brain-tree-read] list_docs with a location and the manual order; a "Local only", archived or missing place is not_found; the limit cuts', async () => {
    const house = await space('Home');
    const secret = await space('Secret');
    const top = await folder(house, 'Construction');
    const titles = ['C', 'A', 'B'];
    const created = [];
    for (const title of titles) created.push(await doc(title, { kind: 'folder', id: top }));
    await doc('Outside', { kind: 'space', id: house });
    await core.moveDoc(fx.ctx, z2(created[2]).id, { location: { kind: 'folder', id: top }, beforeDocId: null, afterDocId: z2(created[0]).id }, key());
    const read = (input: Partial<ChatListDocsInput>, options: { readonly hideLocalOnly: boolean } = CLOUD) => core.listChatDocs(fx.ctx, { state: 'active', limit: 20, order: 'recent', ...input }, options);

    expect((await read({ location: { kind: 'folder', id: top }, order: 'manual' })).map((item) => item.title)).toEqual(['B', 'C', 'A']);
    expect((await read({ location: { kind: 'folder', id: top } })).map((item) => item.title).sort()).toEqual(['A', 'B', 'C']);
    expect((await read({ location: { kind: 'folder', id: top }, order: 'manual', limit: 2 })).map((item) => item.title)).toEqual(['B', 'C']);
    expect((await read({ location: { kind: 'space', id: house } })).map((item) => item.title)).toEqual(['Outside']);
    const shopping = await list(house, 'Shopping');
    await doc('In the list', { kind: 'list', id: shopping });
    expect((await read({ location: { kind: 'list', id: shopping }, order: 'manual' })).map((item) => item.title)).toEqual(['In the list']);

    const secretFolder = await folder(secret, 'Vault');
    await doc('Journal', { kind: 'folder', id: secretFolder });
    await localOnly(secret);
    expect(await domainErrorOf(read({ location: { kind: 'folder', id: secretFolder } }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect((await read({ location: { kind: 'folder', id: secretFolder } }, LOCAL)).map((item) => item.title)).toEqual(['Journal']);
    await testDb.db.update(folders).set({ archivedAt: sql`now()` }).where(eq(folders.id, top));
    expect(await domainErrorOf(read({ location: { kind: 'folder', id: top } }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(read({ location: { kind: 'list', id: randomUUID() } }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await testDb.db.select({ n: count() }).from(docs).where(eq(docs.workspaceId, fx.workspaceId))).toEqual([{ n: 6 }]);
  });
});

function z(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not a record');
  return Object.fromEntries(Object.entries(value));
}

function z2<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
