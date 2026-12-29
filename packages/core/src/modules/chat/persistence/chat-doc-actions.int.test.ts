import { DocLocation, type ChatDocActionKind } from '@physalis/contracts';
import { activity, actors, chatDocActions, chatMessages, items, lists } from '@physalis/db';
import { createChatConversation, createCoreFixture, createUserActor, domainErrorOf, insertChatMessage, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString, { max: 10 });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the Brain actions on docs');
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
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId, title: 'Docs' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId, parts: [{ type: 'text', text: 'archive' }] });
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });
  return { conversationId: item.id, messageId: answer.id };
}

async function newDoc(title = 'Minutes', spaceId = fx.spaceId) {
  const { response } = await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'space', id: spaceId }), contentMd: 'Text.' }, key());
  return { ...response, title };
}

const act = (answer: Answer, seq: number, ref: string, action: ChatDocActionKind, options: { hideLocalOnly: boolean } = CLOUD) =>
  core.applyChatDocAction(fx.ctx, { conversationId: answer.conversationId, messageId: answer.messageId, seq }, { ref, action }, options);
const stateOf = async (id: string) =>
  (await testDb.db.select({ archived: sql<boolean>`${items.archivedAt} is not null`, deleted: sql<boolean>`${items.deletedAt} is not null`, deletedBy: items.deletedByActorId }).from(items).where(eq(items.id, id)))[0];
const brainId = async () => (await testDb.db.select({ id: actors.id }).from(actors).where(and(eq(actors.workspaceId, fx.workspaceId), eq(actors.systemKey, 'brain'))))[0]?.id;
const lifecycleOf = (id: string) =>
  testDb.db
    .select({ operation: activity.operation, actorId: activity.actorId, sessionId: activity.sessionId })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, id), sql`${activity.operation} in ('archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash')`))
    .orderBy(asc(activity.createdAt), asc(activity.id));

describe('[core:brain-doc-actions] the Brain archives, sends to the trash and restores docs', () => {
  it('[core:brain-doc-actions] the four actions as the Brain, one row each with the states, idempotent by the answer and the order', async () => {
    const doc = await newDoc();
    const answer = await streamingAnswer();

    const archived = await act(answer, 1, doc.ref, 'archive');
    expect(archived).toEqual({ kind: 'applied', action: { actionId: ANY_TEXT, docId: doc.id, ref: doc.ref, title: 'Minutes', action: 'archive', state: 'applied', docState: 'archived' } });
    expect((await act(answer, 2, doc.ref, 'delete')).action.docState).toBe('trash');
    expect((await act(answer, 3, doc.ref, 'restore_from_trash')).action.docState).toBe('archived');
    expect((await act(answer, 4, doc.ref, 'restore')).action.docState).toBe('active');
    expect(await act(answer, 1, doc.ref, 'archive')).toEqual(archived);
    expect(await domainErrorOf(act(answer, 1, doc.ref, 'delete'))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });

    const brain = await brainId();
    expect((await lifecycleOf(doc.id)).map((row) => [row.operation, row.actorId, row.sessionId])).toEqual([
      ['archive_doc', brain, null],
      ['delete_doc', brain, null],
      ['restore_doc_from_trash', brain, null],
      ['restore_doc', brain, null],
    ]);
    const rows = await testDb.db
      .select({ seq: chatDocActions.seq, action: chatDocActions.action, before: chatDocActions.stateBefore, after: chatDocActions.stateAfter, by: chatDocActions.requestedByActorId })
      .from(chatDocActions)
      .where(eq(chatDocActions.messageId, answer.messageId))
      .orderBy(asc(chatDocActions.seq));
    expect(rows).toEqual([
      { seq: 1, action: 'archive', before: 'active', after: 'archived', by: fx.actorId },
      { seq: 2, action: 'delete', before: 'archived', after: 'archived_trash', by: fx.actorId },
      { seq: 3, action: 'restore_from_trash', before: 'archived_trash', after: 'archived', by: fx.actorId },
      { seq: 4, action: 'restore', before: 'archived', after: 'active', by: fx.actorId },
    ]);
  });

  it('[core:brain-doc-actions] the person\'s refusals, the cloud model\'s "Local only", another person, the agent and the answer that no longer runs', async () => {
    const doc = await newDoc();
    const answer = await streamingAnswer();
    expect(await domainErrorOf(act(answer, 1, doc.ref, 'restore'))).toMatchObject({ kind: 'validation', issues: [{ code: 'not_archived' }] });
    expect(await domainErrorOf(act(answer, 2, doc.ref, 'restore_from_trash'))).toMatchObject({ kind: 'validation', issues: [{ code: 'not_in_trash' }] });
    expect(await domainErrorOf(act(answer, 3, 'DOC-999', 'archive'))).toEqual({ kind: 'not_found', resource: 'doc' });
    await act(answer, 4, doc.ref, 'archive');
    expect(await domainErrorOf(act(answer, 5, doc.ref, 'archive'))).toMatchObject({ kind: 'validation', issues: [{ code: 'doc_archived' }] });

    const localSpace = (await core.createSpace(fx.ctx, { name: 'Private' }, key())).response.id;
    await core.setSpaceAiPolicy(fx.ctx, localSpace, { aiPolicy: 'local_only' }, key());
    const local = await newDoc('Secret', localSpace);
    expect(await domainErrorOf(act(answer, 6, local.ref, 'archive'))).toEqual({ kind: 'not_found', resource: 'doc' });
    expect((await act(answer, 7, local.ref, 'archive', LOCAL)).action.docState).toBe('archived');

    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const theirs = await streamingAnswer(other.id);
    expect(await domainErrorOf(act(theirs, 1, doc.ref, 'restore'))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.applyChatDocAction({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { ...answer, seq: 8 }, { ref: doc.ref, action: 'restore' }, CLOUD))).toEqual({ kind: 'forbidden' });
    await testDb.db.update(chatMessages).set({ status: 'done' }).where(eq(chatMessages.id, answer.messageId));
    expect(await domainErrorOf(act(answer, 9, doc.ref, 'restore'))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    expect(await domainErrorOf(act(answer, 11, doc.ref, 'restore'))).toMatchObject({ kind: 'validation' });
    expect(await testDb.db.select({ id: chatDocActions.id }).from(chatDocActions).where(eq(chatDocActions.messageId, answer.messageId))).toHaveLength(2);
  });

  it('[core:brain-doc-actions] the person undoes each action with the inverse, as the person; a doc changed after is edit_changed_after; an undone one repeats the outcome', async () => {
    const answer = await streamingAnswer();
    const cases: [ChatDocActionKind, ChatDocActionKind | null][] = [
      ['archive', null],
      ['delete', null],
      ['restore', 'archive'],
      ['restore_from_trash', 'delete'],
    ];
    let seq = 0;
    for (const [action, before] of cases) {
      const doc = await newDoc(`Doc ${action}`);
      if (before === 'archive') await core.archiveDoc(fx.ctx, doc.id, key());
      if (before === 'delete') await core.deleteDoc(fx.ctx, doc.id, key());
      seq += 1;
      const done = await act(answer, seq, doc.ref, action);
      const undone = await core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, done.action.actionId, key());
      expect(undone).toEqual({ replayed: false, response: { action: { ...done.action, state: 'undone', docState: before === null ? 'active' : before === 'archive' ? 'archived' : 'trash' } } });
      const state = await stateOf(doc.id);
      expect(state).toMatchObject(before === null ? { archived: false, deleted: false } : before === 'archive' ? { archived: true, deleted: false } : { archived: false, deleted: true, deletedBy: fx.actorId });
      expect((await lifecycleOf(doc.id)).at(-1)).toMatchObject({ actorId: fx.actorId });
      expect((await core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, done.action.actionId, key())).response.action.state).toBe('undone');
    }

    const changed = await newDoc('Changed after');
    const archived = await act(answer, 5, changed.ref, 'archive');
    await core.restoreDoc(fx.ctx, changed.id, key());
    expect(await domainErrorOf(core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, archived.action.actionId, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['actionId'], code: 'edit_changed_after' }],
    });
    await core.archiveDoc(fx.ctx, changed.id, key());
    expect(await domainErrorOf(core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, archived.action.actionId, key()))).toMatchObject({ issues: [{ code: 'edit_changed_after' }] });

    const listId = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List' }, key())).response.id;
    const inList = (await core.createDoc(fx.ctx, { title: 'In the list', location: DocLocation.parse({ kind: 'list', id: listId }), contentMd: '' }, key())).response;
    const inListAction = await act(answer, 6, inList.ref, 'archive');
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, listId));
    expect(await domainErrorOf(core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, inListAction.action.actionId, key()))).toMatchObject({ issues: [{ code: 'location_archived' }] });

    expect(await domainErrorOf(core.undoChatDocAction(fx.ctx, answer.conversationId, answer.messageId, randomUUID(), key()))).toEqual({ kind: 'not_found', resource: 'chat_message' });
    const { actor: other } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    expect(await domainErrorOf(core.undoChatDocAction({ workspaceId: fx.workspaceId, actorId: other.id }, answer.conversationId, answer.messageId, archived.action.actionId, key()))).toEqual({
      kind: 'not_found',
      resource: 'conversation',
    });
  });

  it('[core:brain-doc-actions] the card comes in the conversation with the current state, in the history of the model and in the export; without the part it comes from the table; purged, only the ref', async () => {
    const doc = await newDoc('Minutes of the meeting');
    const gone = await newDoc('Will vanish');
    const conversationId = (await core.createConversation(fx.ctx, {}, key())).response.id;
    const cloud = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
    const turn = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: `archive ${doc.ref}`, context: [], ...cloud });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    const answer = { conversationId, messageId: turn.assistantMessageId };
    const archived = await act(answer, 1, doc.ref, 'archive');
    const deleted = await act(answer, 2, gone.ref, 'delete');
    await core.finishChatTurn(fx.ctx, conversationId, turn.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Done.' }, { type: 'doc_action', ...deleted.action }], usageId: null, traceId: null, errorCode: null });
    await core.restoreDoc(fx.ctx, doc.id, key());

    const read = await core.getConversation(fx.ctx, conversationId, {});
    expect(read.messages.at(-1)?.docActions).toEqual([{ ...archived.action, docState: 'active' }, deleted.action]);
    const next = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: 'and now?', context: [], ...cloud });
    if (next.kind !== 'started') throw new Error('the turn should start');
    expect(next.history.at(-1)?.text).toBe(
      ['Done.', `[Brain action on ${doc.ref}: archived; now the doc is active.]\n[Brain action on ${gone.ref}: moved to Trash; now the doc is in Trash.]`].join('\n\n'),
    );
    await core.finishChatTurn(fx.ctx, conversationId, next.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Ok.' }], usageId: null, traceId: null, errorCode: null });
    const exported = await core.exportChatConversation(fx.ctx, conversationId, { format: 'md' });
    expect(exported.markdown).toContain(`_Brain action: Archived ${doc.ref} — Minutes of the meeting._`);

    await core.purgeTrashedDoc(fx.ctx, gone.id, key());
    const after = await core.getConversation(fx.ctx, conversationId, {});
    expect(after.messages.find((message) => message.id === turn.assistantMessageId)?.docActions).toEqual([
      { ...archived.action, docState: 'active' },
      { ...deleted.action, title: gone.ref, docState: 'gone' },
    ]);
    const [stored] = await testDb.db.select({ parts: chatMessages.parts }).from(chatMessages).where(eq(chatMessages.id, turn.assistantMessageId));
    expect(JSON.stringify(stored?.parts)).not.toContain('Will vanish');
  });
});

describe('[core:brain-doc-actions] list_docs of the Brain', () => {
  it('[core:brain-doc-actions] lists by state, with a part of the title or the ref, the days left in the trash, without "Local only" for a cloud model, up to the limit', async () => {
    const active = await newDoc('Construction Plan');
    const archived = await newDoc('old Plan');
    const trashed = await newDoc('Draft');
    await core.archiveDoc(fx.ctx, archived.id, key());
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const localSpace = (await core.createSpace(fx.ctx, { name: 'Private' }, key())).response.id;
    await core.setSpaceAiPolicy(fx.ctx, localSpace, { aiPolicy: 'local_only' }, key());
    const local = await newDoc('Secret Plan', localSpace);

    const refs = (docs: readonly { ref: string }[]) => docs.map((doc) => doc.ref);
    expect(refs(await core.listChatDocs(fx.ctx, { query: 'plan' }, CLOUD))).toEqual([active.ref]);
    expect(refs(await core.listChatDocs(fx.ctx, { query: 'plan' }, LOCAL))).toEqual([local.ref, active.ref]);
    expect(refs(await core.listChatDocs(fx.ctx, { query: active.ref.toLowerCase() }, CLOUD))).toEqual([active.ref]);
    expect(await core.listChatDocs(fx.ctx, { query: '100%_' }, CLOUD)).toEqual([]);
    expect(await core.listChatDocs(fx.ctx, { state: 'archived' }, CLOUD)).toEqual([
      { ref: archived.ref, title: 'old Plan', state: 'archived', updatedAt: ANY_TEXT, archivedAt: ANY_TEXT, deletedAt: null, daysLeft: null },
    ]);
    expect(await core.listChatDocs(fx.ctx, { state: 'trash' }, CLOUD)).toEqual([
      { ref: trashed.ref, title: 'Draft', state: 'trash', updatedAt: ANY_TEXT, archivedAt: null, deletedAt: ANY_TEXT, daysLeft: 30 },
    ]);
    expect(await core.listChatDocs(fx.ctx, { limit: 1 }, LOCAL)).toHaveLength(1);
    expect(await domainErrorOf(core.listChatDocs(fx.ctx, { limit: 51 }, CLOUD))).toMatchObject({ kind: 'validation' });
  });
});
