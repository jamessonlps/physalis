import { ActorId, ChatConversationOutput, ChatUndoDocEditResponse, ErrorResponse, type ChatDocEdit } from '@physalis/contracts';
import { createCollabStore, createCore, type ApiCore, type CollabStore } from '@physalis/core';
import { brainDocEditKit, createUserActor, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type BrainDocEditKit, type KitDoc, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { asAiResolver, memoryLogger, movableClock, ORIGIN, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date());
let testDb: TestDb;
let core: ApiCore;
let store: CollabStore;
let token: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let workspace: SeededWorkspace;
let kit: BrainDocEditKit;

const appFor = (apiCore: ApiCore) => createApp({ core: apiCore, ai: asAiResolver(TEST_AI), clock, config: TEST_CONFIG, logger: memoryLogger().logger });

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0, jobQueue: { enqueueInTransaction: () => Promise.resolve(null) } });
  store = createCollabStore(testDb.db);
  token = await loginOverHttp(appFor(core), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  workspace = aurora;
  kit = brainDocEditKit({
    db: testDb.db,
    core,
    store,
    fx: () => ({ workspaceId: workspace.id, actorId: workspace.userActorId, spaceId: workspace.spaceIds[0], ctx: { workspaceId: workspace.id, actorId: workspace.userActorId } }),
  });
});

afterAll(async () => {
  await store.close();
  await testDb.dispose();
});

const key = () => randomUUID();
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const auth = () => ({ Authorization: `Bearer ${token}` });

interface EditedOverHttp {
  readonly doc: KitDoc;
  readonly conversationId: string;
  readonly messageId: string;
  readonly edit: ChatDocEdit;
}

async function editOver(on: SeededWorkspace, contentMd: string, oldText: string, newText: string): Promise<EditedOverHttp> {
  workspace = on;
  const doc = await kit.newDoc(contentMd, 'Plan of the Brain');
  const response = await appFor(core).request(`/workspaces/${on.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({ messageId: randomUUID(), text: `replace "${oldText}" with "${newText}" in ${doc.ref}`, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  const done = events.at(-1);
  if (start?.type !== 'start' || done?.type !== 'done') throw new Error('the conversation should finish');
  const edit = done.message.docEdits?.[0];
  if (edit === undefined) throw new Error(`the response should carry the doc edit: ${done.message.markdown}`);
  return { doc, conversationId: start.conversationId, messageId: done.message.id, edit };
}

async function applied(edited: EditedOverHttp, after: string): Promise<void> {
  const { rows } = await testDb.pool.query<{ id: string }>(`SELECT operation_id AS id FROM chat_doc_edits WHERE id = $1`, [edited.edit.editId]);
  workspace = edited.doc.workspaceId === aurora.id ? aurora : breeze;
  await kit.applies(edited.doc, rows[0]?.id ?? '', after);
}

const undoUrl = (on: SeededWorkspace, conversationId: string, messageId: string, editId: string) =>
  `/workspaces/${on.id}/chat/conversations/${conversationId}/messages/${messageId}/doc-edits/${editId}/undo`;
const undo = (apiCore: ApiCore, url: string, headers: Record<string, string> = auth()) => appFor(apiCore).request(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() } });
const urlOf = (edited: EditedOverHttp, on: SeededWorkspace = aurora) => undoUrl(on, edited.conversationId, edited.messageId, edited.edit.editId);

async function refusedWith(response: Response, code: string): Promise<void> {
  expect(response.status).toBe(422);
  expect((await errorOf(response)).details).toEqual({ issues: [{ path: ['editId'], code }] });
}

describe('[api:brain-revert-over-http] the undo of the Brain doc edit over HTTP', () => {
  it('[api:brain-revert-over-http] the fake edits the doc and the done event carries the card, pending, with no undo', async () => {
    const edited = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    expect(edited.edit).toEqual({ editId: edited.edit.editId, docId: edited.doc.id, ref: edited.doc.ref, title: 'Plan of the Brain', docState: 'active', edit: { status: 'pending' }, undo: null });
  });

  it('[api:brain-revert-over-http] once applied, the undo answers 200 with the card undone, and the reread conversation shows it', async () => {
    const edited = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    await applied(edited, 'A.\n\nNew.');
    const response = await undo(core, urlOf(edited));
    expect(response.status).toBe(200);
    expect(ChatUndoDocEditResponse.parse(await response.json())).toEqual({ edit: { ...edited.edit, edit: { status: 'applied' }, undo: { status: 'pending', restored: 1, kept: 0 } } });
    const read = await appFor(core).request(`/workspaces/${aurora.id}/chat/conversations/${edited.conversationId}`, { headers: auth() });
    const { messages } = ChatConversationOutput.parse(await read.json());
    expect(messages.find((message) => message.id === edited.messageId)?.docEdits?.[0]?.undo).toEqual({ status: 'pending', restored: 1, kept: 0 });
  });

  it('[api:brain-revert-over-http] the edit still in the queue is 422 edit_not_applied', async () => {
    const edited = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    await refusedWith(await undo(core, urlOf(edited)), 'edit_not_applied');
  });

  it('[api:brain-revert-over-http] a second undo with another key is 422 edit_already_undone', async () => {
    const edited = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    await applied(edited, 'A.\n\nNew.');
    expect((await undo(core, urlOf(edited))).status).toBe(200);
    await refusedWith(await undo(core, urlOf(edited)), 'edit_already_undone');
  });

  it('[api:brain-revert-over-http] every passage changed after the edit is 422 edit_changed_after', async () => {
    const edited = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    await applied(edited, 'A.\n\nNew.');
    await kit.personTypes(edited.doc, 'A.\n\nNew, changed by the person.');
    await refusedWith(await undo(core, urlOf(edited)), 'edit_changed_after');
  });

  it('[api:brain-revert-over-http] the conversation of another person, one from another workspace and a non-existent one get 404; the agent 403; the MCP token 401; nothing is written', async () => {
    const mine = await editOver(aurora, 'A.\n\nOld.', 'Old.', 'New.');
    await applied(mine, 'A.\n\nNew.');
    const { actor } = await createUserActor(testDb.db, { workspaceId: aurora.id });
    const theirs = (await core.createConversation({ workspaceId: aurora.id, actorId: actor.id }, {}, key())).response.id;
    const ofBreeze = await editOver(breeze, 'B.\n\nOld.', 'Old.', 'New.');
    const created = (await core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now()))
      .response;
    if (!('token' in created)) throw new Error('no token');
    const before = await databaseFingerprint(testDb.pool);

    for (const url of [
      undoUrl(aurora, theirs, mine.messageId, mine.edit.editId),
      undoUrl(aurora, randomUUID(), mine.messageId, mine.edit.editId),
      urlOf(ofBreeze, aurora),
      urlOf(mine, breeze),
    ]) {
      const response = await undo(core, url);
      expect(response.status, url).toBe(404);
      expect((await errorOf(response)).details, url).toEqual({ resource: 'conversation' });
    }
    const otherEdit = await undo(core, undoUrl(aurora, mine.conversationId, mine.messageId, ofBreeze.edit.editId));
    expect(otherEdit.status).toBe(404);
    expect((await errorOf(otherEdit)).details).toEqual({ resource: 'chat_message' });

    const url = urlOf(mine);
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    expect((await undo(asAgent, url)).status).toBe(403);
    expect((await undo(core, url, { Authorization: `Bearer ${created.token}` })).status).toBe(401);
    expect((await undo(core, url, { Origin: ORIGIN })).status).toBe(401);
    expect(await databaseFingerprint(testDb.pool)).toEqual(before);
  });
});
