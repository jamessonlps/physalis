import { DOC_TASK_LINKS_MAX, DocRef, TASK_DOC_LINKS_MAX, type ChatPart } from '@physalis/contracts';
import { actors, activity, chatMessages, chatTaskEdits, items, links, spaces } from '@physalis/db';
import { createChatConversation, createCoreFixture, createUserActor, domainErrorOf, insertChatMessage, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the Brain links');
});

const key = () => randomUUID();
const CLOUD = { hideLocalOnly: true } as const;
const LOCAL = { hideLocalOnly: false } as const;

interface Answer {
  readonly conversationId: string;
  readonly messageId: string;
}

async function streamingAnswer(authorActorId = fx.actorId): Promise<Answer> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId, title: 'Links' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId, parts: [{ type: 'text', text: 'link' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

const newTask = async (title = 'Review the contract') => (await core.createTask(fx.ctx, { listId: fx.listId, title }, key())).response;
const newDoc = async (title = 'Launch plan') => (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId } }, key())).response;
const editRows = () => testDb.db.select().from(chatTaskEdits).where(eq(chatTaskEdits.workspaceId, fx.workspaceId));
const storedLinks = () => testDb.db.select().from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.category, 'manual')));
const brainActorId = async () => (await testDb.db.select({ id: actors.id }).from(actors).where(and(eq(actors.workspaceId, fx.workspaceId), eq(actors.systemKey, 'brain'))))[0]?.id;
const linkActivities = (itemId: string) =>
  testDb.db
    .select({ id: activity.id, operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId, compensated: activity.compensatedActivityId, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, itemId), inArray(activity.operation, ['add_link', 'remove_link'])))
    .orderBy(activity.createdAt, activity.id);
const personLink = async (taskId: string, docId: string) => (await core.createTaskDocLink(fx.ctx, taskId, { docId }, key())).response;

async function finishWith(answer: Answer, parts: ChatPart[]): Promise<void> {
  await testDb.db.update(chatMessages).set({ status: 'done', parts: [{ type: 'text', text: 'Done.' }, ...parts] }).where(eq(chatMessages.id, answer.messageId));
}

const link = (answer: Answer, seq: number, ref: string, docRef: DocRef, options: { hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatDocLink(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, { ref, docRef }, options);
const unlink = (answer: Answer, seq: number, ref: string, docRef: DocRef, options: { hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatDocUnlink(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, { ref, docRef }, options);
const undo = (answer: Answer, editId: string, idempotencyKey = key()) => core.undoChatTaskEdit(fx.ctx, answer.conversationId, answer.messageId, editId, idempotencyKey);
const invalid = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });

describe('[core:chat-link-doc] the Brain links and unlinks a doc to a task', () => {
  it('[core:chat-link-doc] links as the Brain actor: the explicit link authored by the Brain, add_link on both ends, the card in chat_task_edits with the task revision (not raised), and the key repeated returns the same without writing', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();

    const result = await link(answer, 1, task.ref, doc.ref);

    if (result.kind !== 'applied') throw new Error('should apply');
    const brain = await brainActorId();
    expect(brain).toBeDefined();
    expect(result.edit).toEqual({
      editId: (await editRows())[0]?.id,
      taskId: task.id,
      ref: task.ref,
      title: 'Review the contract',
      changes: [{ field: 'docLink', label: 'Linked doc', before: '—', after: `${doc.ref} · Launch plan` }],
      state: 'applied',
    });
    expect((await storedLinks()).map((row) => [row.fromItemId, row.toItemId, row.kind, row.authorActorId])).toEqual([[task.id, doc.id, 'related', brain]]);
    const taskActivity = await linkActivities(task.id);
    expect(taskActivity).toMatchObject([{ operation: 'add_link', actorId: brain, sessionId: null, compensated: null, revision: null }]);
    expect(await linkActivities(doc.id)).toEqual([expect.objectContaining({ operation: 'add_link', actorId: brain })]);
    const [row] = await editRows();
    expect(row).toMatchObject({ messageId: answer.messageId, seq: 1, taskId: task.id, revisionAfter: 1, activityId: taskActivity[0]?.id, requestedByActorId: fx.actorId, state: 'applied', undoneAt: null });
    expect(row?.before).toMatchObject({ docId: doc.id, docRef: doc.ref, linked: false });
    expect(row?.after).toMatchObject({ docId: doc.id, docRef: doc.ref, linked: true });
    expect((await core.getTask(fx.ctx, task.id)).revision).toBe(1);

    expect(await link(answer, 1, task.ref, doc.ref)).toEqual(result);
    expect(await storedLinks()).toHaveLength(1);
    expect(await editRows()).toHaveLength(1);
    await finishWith(answer, [{ type: 'task_edit', ...result.edit }]);
    expect((await core.getConversation(fx.ctx, answer.conversationId, {})).messages.at(-1)?.edits).toEqual([result.edit]);
    expect((await core.listTaskDocs(fx.ctx, task.id, {})).items.map((reference) => [reference.item.ref, reference.origins])).toEqual([[doc.ref, ['linked']]]);
  });

  it('[core:chat-link-doc] unlinks the explicit link as the Brain with remove_link on both ends and the inverse card; a pair already linked or not linked writes nothing, and takes no card', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const other = await newDoc('Another doc');
    const answer = await streamingAnswer();
    await personLink(task.id, doc.id);

    expect(await link(answer, 1, task.ref, doc.ref)).toEqual({ kind: 'already_linked', ref: task.ref, docRef: doc.ref });
    expect(await unlink(answer, 2, task.ref, other.ref)).toEqual({ kind: 'not_linked', ref: task.ref, docRef: other.ref });
    expect(await editRows()).toEqual([]);
    expect(await storedLinks()).toHaveLength(1);

    const result = await unlink(answer, 3, task.ref, doc.ref);

    if (result.kind !== 'applied') throw new Error('should apply');
    expect(result.edit.changes).toEqual([{ field: 'docLink', label: 'Linked doc', before: `${doc.ref} · Launch plan`, after: '—' }]);
    expect(await storedLinks()).toEqual([]);
    const brain = await brainActorId();
    expect((await linkActivities(task.id)).map((entry) => [entry.operation, entry.actorId === brain ? 'brain' : 'person'])).toEqual([['add_link', 'person'], ['remove_link', 'brain']]);
    expect((await linkActivities(doc.id)).map((entry) => entry.operation)).toEqual(['add_link', 'remove_link']);
    const [row] = await editRows();
    expect(row?.before).toMatchObject({ linked: true });
    expect(row?.after).toMatchObject({ linked: false });
    expect(row?.revisionAfter).toBe(1);
  });

  it('[core:chat-link-doc] each refusal writes nothing: task or doc missing, archived task, archived doc, a doc in the Trash, the links limit and a response that is not running', async () => {
    const task = await newTask();
    const archivedTask = await newTask('Archived one');
    const doc = await newDoc();
    const archivedDoc = await newDoc('Archived');
    const trashedDoc = await newDoc('In Trash');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedTask.id, expectedRevision: 1 }] }, key());
    await core.archiveDoc(fx.ctx, archivedDoc.id, key());
    await core.deleteDoc(fx.ctx, trashedDoc.id, key());
    const answer = await streamingAnswer();

    expect(await domainErrorOf(link(answer, 1, 'TASK-9999', doc.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(link(answer, 2, task.ref, DocRef.parse('DOC-9999')))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(link(answer, 3, archivedTask.ref, doc.ref))).toEqual(invalid('ref', 'task_archived'));
    expect(await domainErrorOf(link(answer, 4, task.ref, archivedDoc.ref))).toEqual(invalid('docRef', 'doc_archived'));
    expect(await domainErrorOf(link(answer, 5, task.ref, trashedDoc.ref))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect(await domainErrorOf(unlink(answer, 6, task.ref, archivedDoc.ref))).toEqual(invalid('docRef', 'doc_archived'));

    const crowdedTask = await newTask('Full');
    const crowdedDoc = await newDoc('Full up');
    await testDb.db.execute(sql`
      with seeded as (
        insert into items (workspace_id, type, title, ref, author_actor_id)
        select ${fx.workspaceId}::uuid, 'doc'::item_type, 'SEED' || g, 'SEED-' || g, ${fx.actorId}::uuid from generate_series(1, ${TASK_DOC_LINKS_MAX}) g
        returning id
      )
      insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
      select ${fx.workspaceId}::uuid, ${crowdedTask.id}::uuid, seeded.id, 'related', 'manual', ${fx.actorId}::uuid from seeded
    `);
    expect(await domainErrorOf(link(answer, 7, crowdedTask.ref, doc.ref))).toEqual(invalid('docId', 'links_limit'));
    await testDb.db.execute(sql`
      with seeded as (
        insert into items (workspace_id, type, title, ref, author_actor_id)
        select ${fx.workspaceId}::uuid, 'task'::item_type, 'TSEED' || g, 'TSEED-' || g, ${fx.actorId}::uuid from generate_series(1, ${DOC_TASK_LINKS_MAX}) g
        returning id
      )
      insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
      select ${fx.workspaceId}::uuid, seeded.id, ${crowdedDoc.id}::uuid, 'related', 'manual', ${fx.actorId}::uuid from seeded
    `);
    expect(await domainErrorOf(link(answer, 8, task.ref, crowdedDoc.ref))).toEqual(invalid('docId', 'links_limit'));
    expect(await editRows()).toEqual([]);
    expect((await storedLinks()).length).toBe(TASK_DOC_LINKS_MAX + DOC_TASK_LINKS_MAX);

    await finishWith(answer, []);
    expect(await domainErrorOf(link(answer, 9, task.ref, doc.ref))).toEqual({ kind: 'not_found', resource: 'chat_message' });
  });

  it('[core:chat-link-doc] a cloud model does not see a task or a doc of a "Local only" space (not_found), a local model does; the person only: the agent is forbidden and someone else gets not_found conversation', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, fx.spaceId));

    expect(await domainErrorOf(link(answer, 1, task.ref, doc.ref, CLOUD))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(unlink(answer, 2, task.ref, doc.ref, CLOUD))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await link(answer, 3, task.ref, doc.ref, LOCAL)).kind).toBe('applied');
    await testDb.db.update(spaces).set({ aiPolicy: 'allowed' }).where(eq(spaces.id, fx.spaceId));

    const otherSpace = await testDb.db.insert(spaces).values({ workspaceId: fx.workspaceId, name: 'Local only', position: 'z', aiPolicy: 'local_only' }).returning({ id: spaces.id });
    const hiddenDoc = (await core.createDoc(fx.ctx, { title: 'Hidden doc', location: { kind: 'space', id: String(otherSpace[0]?.id) } }, key())).response;
    expect(await domainErrorOf(link(answer, 4, task.ref, hiddenDoc.ref, CLOUD))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await link(answer, 5, task.ref, hiddenDoc.ref, LOCAL)).kind).toBe('applied');

    const { actor: outsider } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another' });
    const target = { conversationId: answer.conversationId, messageId: answer.messageId, seq: 6 };
    expect(await domainErrorOf(core.applyChatDocLink({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, target, { ref: task.ref, docRef: doc.ref }, CLOUD))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.applyChatDocUnlink({ workspaceId: fx.workspaceId, actorId: outsider.id }, target, { ref: task.ref, docRef: doc.ref }, CLOUD))).toMatchObject({ kind: 'not_found' });
  });

  it('[core:chat-link-doc] with the group of editing tasks turned off it refuses before writing; the other groups do not matter; with it on again it applies', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();

    await core.setBrainAbility(fx.ctx, { group: 'edit_tasks', enabled: false }, key());
    const refused = { kind: 'forbidden', code: 'brain_ability_off' };
    expect(await domainErrorOf(link(answer, 1, task.ref, doc.ref))).toMatchObject(refused);
    expect(await domainErrorOf(unlink(answer, 2, task.ref, doc.ref))).toMatchObject(refused);
    expect(await storedLinks()).toEqual([]);
    expect(await editRows()).toEqual([]);

    await core.setBrainAbility(fx.ctx, { group: 'edit_tasks', enabled: true }, key());
    await core.setBrainAbility(fx.ctx, { group: 'structure', enabled: false }, key());
    expect((await link(answer, 3, task.ref, doc.ref)).kind).toBe('applied');
  });

  it('[core:chat-link-doc] the eleventh write of the reply is refused: the order of a write is from 1 to 10', async () => {
    const task = await newTask();
    const answer = await streamingAnswer();
    for (let seq = 1; seq <= 10; seq += 1) expect((await link(answer, seq, task.ref, (await newDoc(`Doc ${String(seq)}`)).ref)).kind).toBe('applied');
    expect(await domainErrorOf(link(answer, 11, task.ref, (await newDoc('Doc 11')).ref))).toMatchObject({ kind: 'validation' });
    expect(await editRows()).toHaveLength(10);
    expect(await storedLinks()).toHaveLength(10);
  });

  it('[core:chat-link-doc] two simultaneous requests for the same pair: one applies and the other reports already_linked, with a single link', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const first = await streamingAnswer();
    const second = await streamingAnswer();

    const results = await Promise.all([link(first, 1, task.ref, doc.ref), link(second, 1, task.ref, doc.ref)]);

    expect(results.map((result) => result.kind).sort()).toEqual(['already_linked', 'applied']);
    expect(await storedLinks()).toHaveLength(1);
    expect(await editRows()).toHaveLength(1);
  });
});

describe('[core:chat-link-doc-undo] the person undoes the Brain link', () => {
  it('[core:chat-link-doc-undo] undoing a "linked" removes the link with the person activity compensating the Brain one, marks the edit undone and keeps the doc; repeating returns the same', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();
    const applied = await link(answer, 1, task.ref, doc.ref);
    if (applied.kind !== 'applied') throw new Error('should apply');
    await finishWith(answer, [{ type: 'task_edit', ...applied.edit }]);

    const undone = await undo(answer, applied.edit.editId);

    expect(undone.response.edit).toEqual({ ...applied.edit, state: 'undone' });
    expect(await storedLinks()).toEqual([]);
    const brainAdd = (await linkActivities(task.id))[0];
    const compensation = (await linkActivities(task.id))[1];
    expect(compensation).toMatchObject({ operation: 'remove_link', actorId: fx.actorId, sessionId: null, compensated: brainAdd?.id, revision: null });
    expect((await linkActivities(doc.id)).map((entry) => entry.operation)).toEqual(['add_link', 'remove_link']);
    expect((await core.getTask(fx.ctx, task.id)).revision).toBe(1);
    expect((await testDb.db.select({ archivedAt: items.archivedAt }).from(items).where(eq(items.id, doc.id)))[0]?.archivedAt).toBeNull();
    expect((await editRows())[0]).toMatchObject({ state: 'undone' });
    expect(await undo(answer, applied.edit.editId)).toMatchObject({ response: { edit: { state: 'undone' } } });
    expect(await storedLinks()).toEqual([]);
    expect(await linkActivities(task.id)).toHaveLength(2);
  });

  it('[core:chat-link-doc-undo] undoing an "unlinked" makes the link again, as the person, with a new link id; the pair linked meanwhile, a doc archived or in the Trash and the links limit refuse', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();
    const original = await personLink(task.id, doc.id);
    const applied = await unlink(answer, 1, task.ref, doc.ref);
    if (applied.kind !== 'applied') throw new Error('should apply');

    const undone = await undo(answer, applied.edit.editId);

    expect(undone.response.edit.state).toBe('undone');
    const restored = await storedLinks();
    expect(restored.map((row) => [row.fromItemId, row.toItemId, row.authorActorId === fx.actorId])).toEqual([[task.id, doc.id, true]]);
    expect(restored[0]?.id).not.toBe(original.id);
    const entries = await linkActivities(task.id);
    expect(entries.map((entry) => entry.operation)).toEqual(['add_link', 'remove_link', 'add_link']);
    expect(entries[2]).toMatchObject({ actorId: fx.actorId, compensated: entries[1]?.id });

    const meanwhile = await newDoc('Relinked after');
    const archived = await newDoc('Archived after');
    const trashed = await newDoc('In Trash after');
    const outcomes = new Map<string, string>();
    for (const target of [meanwhile, archived, trashed]) {
      await personLink(task.id, target.id);
      const seq = outcomes.size + 2;
      const done = await unlink(answer, seq, task.ref, target.ref);
      if (done.kind !== 'applied') throw new Error('should apply');
      outcomes.set(target.ref, done.edit.editId);
    }
    await personLink(task.id, meanwhile.id);
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const changed = invalid('editId', 'edit_changed_after');
    for (const ref of [meanwhile.ref, archived.ref, trashed.ref]) expect(await domainErrorOf(undo(answer, String(outcomes.get(ref))))).toEqual(changed);
    expect((await storedLinks()).filter((row) => row.toItemId === archived.id || row.toItemId === trashed.id)).toEqual([]);

    const limited = await newTask('For the limit');
    const limitedDoc = await newDoc('Doc of the limit');
    await personLink(limited.id, limitedDoc.id);
    const limitAnswer = await streamingAnswer();
    const removed = await unlink(limitAnswer, 1, limited.ref, limitedDoc.ref);
    if (removed.kind !== 'applied') throw new Error('should apply');
    await testDb.db.execute(sql`
      with seeded as (
        insert into items (workspace_id, type, title, ref, author_actor_id)
        select ${fx.workspaceId}::uuid, 'doc'::item_type, 'LSEED' || g, 'LSEED-' || g, ${fx.actorId}::uuid from generate_series(1, ${TASK_DOC_LINKS_MAX}) g
        returning id
      )
      insert into links (workspace_id, from_item_id, to_item_id, kind, category, author_actor_id)
      select ${fx.workspaceId}::uuid, ${limited.id}::uuid, seeded.id, 'related', 'manual', ${fx.actorId}::uuid from seeded
    `);
    expect(await domainErrorOf(undo(limitAnswer, removed.edit.editId))).toEqual(invalid('docId', 'links_limit'));
    expect((await editRows()).find((row) => row.id === removed.edit.editId)?.state).toBe('applied');
  });

  it('[core:chat-link-doc-undo] a "linked" edit whose link the person removed meanwhile, or removed and made again (another link id), is edit_changed_after; an archived task is task_archived and a deleted one is not_found task; an archived doc does not prevent the removal', async () => {
    const task = await newTask('To change');
    const doc = await newDoc();
    const answer = await streamingAnswer();
    const first = await link(answer, 1, task.ref, doc.ref);
    if (first.kind !== 'applied') throw new Error('should apply');
    const madeAgain = await link(answer, 2, task.ref, (await newDoc('Second')).ref);
    if (madeAgain.kind !== 'applied') throw new Error('should apply');

    const [stored] = await storedLinks();
    await core.deleteTaskDocLink(fx.ctx, task.id, String(stored?.id), key());
    await personLink(task.id, doc.id);
    expect(await domainErrorOf(undo(answer, first.edit.editId))).toEqual(invalid('editId', 'edit_changed_after'));
    expect(await storedLinks()).toHaveLength(2);

    await core.archiveDoc(fx.ctx, (await core.listTaskDocs(fx.ctx, task.id, {})).items.map((reference) => reference.item.id).find((id) => id !== doc.id) ?? '', key());
    expect((await undo(answer, madeAgain.edit.editId)).response.edit.state).toBe('undone');

    const archivedTask = await newTask('Archived one after');
    const archivedDoc = await newDoc('For the task archived');
    const second = await streamingAnswer();
    const onArchived = await link(second, 1, archivedTask.ref, archivedDoc.ref);
    if (onArchived.kind !== 'applied') throw new Error('should apply');
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: archivedTask.id, expectedRevision: 1 }] }, key());
    expect(await domainErrorOf(undo(second, onArchived.edit.editId))).toEqual(invalid('editId', 'task_archived'));

    const deletedTask = await newTask('Deleted after');
    const deletedDoc = await newDoc('For the task that was deleted');
    const third = await streamingAnswer();
    const onDeleted = await link(third, 1, deletedTask.ref, deletedDoc.ref);
    if (onDeleted.kind !== 'applied') throw new Error('should apply');
    await core.deleteTask(fx.ctx, deletedTask.id, { expectedRevision: 1 }, key());
    expect(await domainErrorOf(undo(third, onDeleted.edit.editId))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:chat-link-doc-undo] only the author undoes: the agent is forbidden and someone else gets not_found; an edit of another conversation is not_found chat_message', async () => {
    const task = await newTask();
    const doc = await newDoc();
    const answer = await streamingAnswer();
    const applied = await link(answer, 1, task.ref, doc.ref);
    if (applied.kind !== 'applied') throw new Error('should apply');
    const otherAnswer = await streamingAnswer();
    const { actor: outsider } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another' });

    expect(await domainErrorOf(core.undoChatTaskEdit({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, answer.conversationId, answer.messageId, applied.edit.editId, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.undoChatTaskEdit({ workspaceId: fx.workspaceId, actorId: outsider.id }, answer.conversationId, answer.messageId, applied.edit.editId, key()))).toMatchObject({ kind: 'not_found' });
    expect(await domainErrorOf(undo(otherAnswer, applied.edit.editId))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(await storedLinks()).toHaveLength(1);
  });
});
