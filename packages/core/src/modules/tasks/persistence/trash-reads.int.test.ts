import type { TaskOutput } from '@physalis/contracts';
import {
  createChatConversation,
  createCoreFixture,
  createFakeEmbeddingPort,
  createLink,
  createTaskViaCore,
  FAKE_PORT_DIMENSION,
  insertChatMessage,
  insertChunkRow,
  insertNotificationRow,
  insertReminderRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContextScope } from '../../brain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { expandContext, indexItem } from '../../brain/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const key = () => `readings-${randomUUID()}`;
const TODAY = '2026-11-10';
const EVERYTHING: ContextScope = { visible: (candidates) => Promise.resolve(new Set(candidates.map((candidate) => candidate.id))) };
const SHOW = { hideLocalOnly: false };

const NOT_FOUND = { kind: 'not_found', resource: 'task' };

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

let gone: TaskOutput;
let goneChild: TaskOutput;
let linked: TaskOutput;
let alive: TaskOutput;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  fx = await createCoreFixture(testDb.db, 'Readings workspace');
  const make = (title: string, extra: { parentTaskId?: string; dueDate?: string } = {}) => createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
  alive = await make('Live zebra that stays');
  linked = await make('Neighbor of the deleted one');
  gone = await make('Deleted zebra with secret', { dueDate: TODAY });
  goneChild = await make('Child of the deleted one', { parentTaskId: gone.id });
  const base = { workspaceId: fx.workspaceId };
  await createLink(testDb.db, { ...base, fromItemId: gone.id, toItemId: linked.id, kind: 'related', authorActorId: fx.actorId });
  await createLink(testDb.db, { ...base, fromItemId: gone.id, toItemId: linked.id, kind: 'mentions', category: 'extracted' });
  await core.addComment(fx.ctx, gone.id, { bodyMd: 'Comment' }, key());
  await core.createChecklist(fx.ctx, gone.id, { title: 'List of steps' }, key());
  await core.setFavorite(fx.ctx, { kind: 'task', id: gone.id }, key());
  await core.setFavorite(fx.ctx, { kind: 'task', id: alive.id }, key());
  const reminder = await insertReminderRow(testDb.db, { ...base, itemId: gone.id, authorActorId: fx.actorId });
  await insertNotificationRow(testDb.db, { ...base, recipientActorId: fx.actorId, itemId: gone.id, reminderId: reminder.id });
  await insertChunkRow(testDb.db, { ...base, itemId: gone.id, text: 'Deleted zebra with secret' });
  await core.deleteTask(fx.ctx, gone.id, { expectedRevision: 1 }, key());
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[core:trash-disappears-from-reads] a deleted task disappears from every read', () => {
  it('[core:trash-disappears-from-reads] the reads by id (the task, the subtasks, the activity, the tags, the content, the links, the AI context and the reminder ones) give not_found', async () => {
    const byId: Record<string, () => Promise<unknown>> = {
      getTask: () => core.getTask(fx.ctx, gone.id),
      getTaskByRef: () => core.getTask(fx.ctx, gone.ref),
      getTaskChild: () => core.getTask(fx.ctx, goneChild.id),
      listTaskTags: () => core.listTaskTags(fx.ctx, gone.id),
      listSubtasks: () => core.listSubtasks(fx.ctx, gone.id),
      listTaskActivity: () => core.listTaskActivity(fx.ctx, gone.id, { limit: 10 }),
      getTaskContentSummary: () => core.getTaskContentSummary(fx.ctx, gone.id),
      listTaskLinks: () => core.listTaskLinks(fx.ctx, gone.id),
      listLinkCandidates: () => core.listLinkCandidates(fx.ctx, gone.id, {}),
      listChecklists: () => core.listChecklists(fx.ctx, gone.id),
      listComments: () => core.listComments(fx.ctx, gone.id, {}),
      listTaskFields: () => core.listTaskFields(fx.ctx, gone.id),
      getTaskRecurrence: () => core.getTaskRecurrence(fx.ctx, gone.id),
      listReminders: () => core.listReminders(fx.ctx, gone.id),
      listAttachments: () => core.listAttachments(fx.ctx, gone.id),
      getTaskAiContext: () => core.getTaskAiContext(fx.ctx, gone.id, 'description'),
    };
    const results = await Promise.all(Object.entries(byId).map(async ([name, read]) => [name, await errorOf(read())] as const));
    expect(Object.fromEntries(results)).toEqual(Object.fromEntries(Object.keys(byId).map((name) => [name, NOT_FOUND])));
  });

  it('[core:trash-disappears-from-reads] the list, the hierarchy, "My work", the search (lexical and by the chunks), the links, the graph context, the favorites, the notifications and the chat do not show it', async () => {
    const titles = (await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 })).items.map((item) => item.title).sort();
    expect(titles).toEqual(['Live zebra that stays', 'Neighbor of the deleted one']);

    const statuses = (await core.listStatuses(fx.ctx, fx.listId)).items;
    expect(statuses.reduce((sum, status) => sum + status.taskCount, 0)).toBe(2);
    const hierarchyList = (await core.getHierarchy(fx.ctx)).spaces.flatMap((space) => space.lists).find((list) => list.id === fx.listId);
    expect(JSON.stringify(hierarchyList)).not.toContain(gone.id);

    const work = await core.getMyWork(fx.ctx, TODAY, '2026-11-08');
    expect(JSON.stringify(work)).not.toContain(gone.id);

    expect((await core.searchTasks(fx.ctx, { q: 'secret' })).items.map((item) => item.ref)).toEqual([]);
    expect((await core.searchTasks(fx.ctx, { q: gone.ref })).items).toEqual([]);
    const hybrid = await core.search(fx.ctx, { q: 'Zebra' });
    expect(hybrid.items.map((item) => item.ref)).toEqual([alive.ref]);

    expect((await core.listTaskLinks(fx.ctx, linked.id)).items.map((link) => link.task.ref)).toEqual([]);
    expect((await core.listLinkCandidates(fx.ctx, linked.id, {})).items.map((item) => item.id)).not.toContain(gone.id);
    const context = await expandContext(testDb.db, fx.ctx, { ref: linked.ref }, EVERYTHING);
    expect(context.neighbors).toEqual([]);

    expect((await core.listFavorites(fx.ctx)).tasks.map((item) => item.taskId)).toEqual([alive.id]);
    expect((await core.listNotifications(fx.ctx, {})).items).toEqual([]);
    expect((await core.countUnreadNotifications(fx.ctx)).unread).toBe(0);

    const chatList = (await core.listChatTasks(fx.ctx, { listId: fx.listId }, SHOW)) ?? [];
    expect(chatList.map((source) => source.ref).sort()).toEqual([linked.ref, alive.ref].sort());
    expect(await core.readChatSource(fx.ctx, gone.ref, { ...SHOW, query: null })).toBeNull();
    expect(((await core.expandChatContext(fx.ctx, linked.ref, 1, SHOW)) ?? []).map((source) => source.ref)).toEqual([linked.ref]);
  });
});

const axis = (index: number): number[] => Array.from({ length: FAKE_PORT_DIMENSION }, (_, position) => (position === index ? 1 : 0));
const vectorOf = (text: string): readonly number[] | undefined => (text === 'feline' || /\bcat\b/iu.test(text) ? axis(0) : undefined);

describe('[core:trash-disappears-from-reads] the chunk with a vector and the chat', () => {
  it('[core:trash-disappears-from-reads] the chunk with a vector of the deleted task does not show up in the semantic layer of the search, and comes back with the task restored', async () => {
    const world = await createCoreFixture(testDb.db, 'Semantic layer workspace');
    const port = createFakeEmbeddingPort({ local: null, vectorOf });
    const searching = createCore(testDb.db, { queryEmbedding: () => port });
    const cat = (await searching.createTask(world.ctx, { listId: world.listId, title: 'The house cat', descriptionMd: 'cat' }, key())).response;
    await indexItem(testDb.db, world.workspaceId, cat.id, { embedding: port });
    const withVector = await testDb.pool.query('SELECT 1 FROM chunks WHERE item_id = $1 AND embedding IS NOT NULL', [cat.id]);
    expect(withVector.rowCount).toBeGreaterThan(0);

    const before = await searching.search(world.ctx, { q: 'feline' });
    expect(before.layers).toContain('semantic');
    expect(before.items.map((item) => item.id)).toEqual([cat.id]);

    await searching.deleteTask(world.ctx, cat.id, { expectedRevision: 1 }, key());
    const during = await searching.search(world.ctx, { q: 'feline' });
    expect(during.layers).toContain('semantic');
    expect(during.items).toEqual([]);

    await searching.restoreFromTrash(world.ctx, cat.id, key());
    expect((await searching.search(world.ctx, { q: 'feline' })).items.map((item) => item.id)).toEqual([cat.id]);
  });

  it('[core:trash-disappears-from-reads] the conversation and the export do not show the title or the snippet of the cited task that went to the trash, nor the tasks created by the proposal; the live task stays as it is', async () => {
    const world = await createCoreFixture(testDb.db, 'Workspace of the chat');
    const make = async (title: string) => (await core.createTask(world.ctx, { listId: world.listId, title }, key())).response;
    const trashed = await make('Secret title of the deleted one');
    const kept = await make('Title of the live one');
    const doc = (await core.createDoc(world.ctx, { title: 'Cited doc', location: { kind: 'space', id: world.spaceId } }, key())).response;
    const { item } = await createChatConversation(testDb.db, { workspaceId: world.workspaceId, authorActorId: world.actorId, title: 'Chat' });
    await insertChatMessage(testDb.db, { workspaceId: world.workspaceId, conversationItemId: item.id, authorActorId: world.actorId, parts: [{ type: 'text', text: 'oi' }] });
    const citation = (n: number, task: { ref: string }, title: string) => ({ n, kind: 'task' as const, ref: task.ref, title, revision: 1, excerpt: `passage of ${title}`, where: 'List', fileId: null });
    const card = (task: { ref: string }, title: string) => ({ ref: task.ref, title, statusName: 'To do', statusGroup: 'not_started' as const, priority: null, assigneeName: null, dueDate: null });
    const proposalId = randomUUID();
    const answer = await insertChatMessage(testDb.db, {
      workspaceId: world.workspaceId,
      conversationItemId: item.id,
      role: 'assistant',
      parts: [
        { type: 'text', text: 'See [1] and [2].' },
        { type: 'citations', items: [citation(1, trashed, 'Secret title of the deleted one'), citation(2, kept, 'Title of the live one'), { ...citation(3, doc, 'Cited doc'), kind: 'doc' as const }] },
        { type: 'tasks', items: [card(trashed, 'Secret title of the deleted one'), card(kept, 'Title of the live one')] },
        { type: 'task_proposal', proposalId, listId: world.listId, tasks: [{ title: 'Proposal', description: null, dueDate: null, priority: null }] },
      ],
    });
    await core.acceptChatProposal(world.ctx, item.id, answer.id, proposalId, { listId: world.listId, taskIndexes: [0] }, key());
    const created = (await core.getConversation(world.ctx, item.id, {})).messages.find((message) => message.id === answer.id)?.proposal?.outcome?.tasks ?? [];
    expect(created).toHaveLength(1);
    await core.deleteTask(world.ctx, trashed.id, { expectedRevision: 1 }, key());
    await core.deleteTask(world.ctx, created[0]?.id ?? '', { expectedRevision: 1 }, key());

    const read = (await core.getConversation(world.ctx, item.id, {})).messages.find((message) => message.id === answer.id);
    const exported = await core.exportChatConversation(world.ctx, item.id, { format: 'md' });

    expect(read?.citations?.map((entry) => [entry.ref, entry.title, entry.excerpt, entry.where])).toEqual([
      [trashed.ref, trashed.ref, '', null],
      [kept.ref, 'Title of the live one', 'passage of Title of the live one', 'List'],
      [doc.ref, 'Cited doc', 'passage of Cited doc', 'List'],
    ]);
    expect(read?.tasks?.map((entry) => [entry.ref, entry.title])).toEqual([
      [trashed.ref, trashed.ref],
      [kept.ref, 'Title of the live one'],
    ]);
    expect(read?.proposal?.outcome).toEqual({ state: 'accepted', listId: world.listId, tasks: [] });
    expect(JSON.stringify(read)).not.toContain('Secret title of the deleted one');
    expect(exported.markdown).not.toContain('Secret title of the deleted one');
    expect(exported.markdown).toContain('Title of the live one');

    const { item: plain } = await createChatConversation(testDb.db, { workspaceId: world.workspaceId, authorActorId: world.actorId, title: 'No citations' });
    await insertChatMessage(testDb.db, { workspaceId: world.workspaceId, conversationItemId: plain.id, authorActorId: world.actorId, parts: [{ type: 'text', text: 'only text' }] });
    expect((await core.getConversation(world.ctx, plain.id, {})).messages.map((message) => message.markdown)).toEqual(['only text']);
  });
});
