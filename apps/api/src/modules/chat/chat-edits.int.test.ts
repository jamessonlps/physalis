import { ActorId, ChatUndoEditResponse, ErrorResponse, type ChatTaskEdit } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createUserActor, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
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
let token: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;

const appFor = (apiCore: ApiCore) => createApp({ core: apiCore, ai: asAiResolver(TEST_AI), clock, config: TEST_CONFIG, logger: memoryLogger().logger });

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
  token = await loginOverHttp(appFor(core), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const key = () => randomUUID();
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const auth = () => ({ Authorization: `Bearer ${token}` });

async function newTask(workspace: SeededWorkspace): Promise<{ readonly id: string; readonly ref: string }> {
  const listId = workspace.lists[0]?.id;
  if (listId === undefined) throw new Error('no list');
  const { response } = await core.createTask({ workspaceId: workspace.id, actorId: workspace.userActorId }, { listId, title: 'Review the contract' }, key());
  return { id: response.id, ref: response.ref };
}

async function editOver(workspace: SeededWorkspace, ref: string): Promise<{ readonly conversationId: string; readonly messageId: string; readonly edit: ChatTaskEdit }> {
  const response = await appFor(core).request(`/workspaces/${workspace.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messageId: randomUUID(), text: `change ${ref} to in progress`, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  const done = events.at(-1);
  if (start?.type !== 'start' || done?.type !== 'done') throw new Error('the conversation should finish');
  const edit = done.message.edits?.[0];
  if (edit === undefined) throw new Error('the response should carry the edit');
  return { conversationId: start.conversationId, messageId: done.message.id, edit };
}

const undoUrl = (workspace: SeededWorkspace, conversationId: string, messageId: string, editId: string) =>
  `/workspaces/${workspace.id}/chat/conversations/${conversationId}/messages/${messageId}/edits/${editId}/undo`;
const undo = (apiCore: ApiCore, url: string, headers: Record<string, string> = auth()) => appFor(apiCore).request(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() } });

describe('the edit of the Brain over HTTP', () => {
  it('[api:chat-edit-isolation] the fake edits the task in the answer and the undo of the person restores the status; the re-read conversation shows it undone', async () => {
    const task = await newTask(aurora);
    const { conversationId, messageId, edit } = await editOver(aurora, task.ref);
    expect(edit).toMatchObject({ ref: task.ref, state: 'applied', changes: [{ field: 'status', label: 'Status', before: 'To do', after: 'In progress' }] });
    expect((await core.getTask({ workspaceId: aurora.id, actorId: aurora.userActorId }, task.id)).revision).toBe(2);

    const response = await undo(core, undoUrl(aurora, conversationId, messageId, edit.editId));
    expect(response.status).toBe(200);
    expect(ChatUndoEditResponse.parse(await response.json())).toEqual({ edit: { ...edit, state: 'undone' } });
    const after = await core.getTask({ workspaceId: aurora.id, actorId: aurora.userActorId }, task.id);
    expect(after.revision).toBe(3);
    const read = await appFor(core).request(`/workspaces/${aurora.id}/chat/conversations/${conversationId}`, { headers: auth() });
    expect(JSON.stringify(await read.json())).toContain('"state":"undone"');
  });

  it('[api:chat-edit-isolation] the conversation of another person, one from another workspace and a non-existent one get 404; the agent 403; the MCP token 401; nothing is written', async () => {
    const task = await newTask(aurora);
    const mine = await editOver(aurora, task.ref);
    const { actor } = await createUserActor(testDb.db, { workspaceId: aurora.id });
    const theirs = (await core.createConversation({ workspaceId: aurora.id, actorId: actor.id }, {}, key())).response.id;
    const breezeTask = await newTask(breeze);
    const ofBreeze = await editOver(breeze, breezeTask.ref);
    const created = (await core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now()))
      .response;
    if (!('token' in created)) throw new Error('no token');
    const before = await databaseFingerprint(testDb.pool);

    for (const url of [
      undoUrl(aurora, theirs, mine.messageId, mine.edit.editId),
      undoUrl(aurora, randomUUID(), mine.messageId, mine.edit.editId),
      undoUrl(aurora, ofBreeze.conversationId, ofBreeze.messageId, ofBreeze.edit.editId),
      undoUrl(breeze, mine.conversationId, mine.messageId, mine.edit.editId),
    ]) {
      const response = await undo(core, url);
      expect(response.status, url).toBe(404);
      expect((await errorOf(response)).details, url).toEqual({ resource: 'conversation' });
    }
    const otherEdit = await undo(core, undoUrl(aurora, mine.conversationId, mine.messageId, ofBreeze.edit.editId));
    expect(otherEdit.status).toBe(404);
    expect((await errorOf(otherEdit)).details).toEqual({ resource: 'chat_message' });

    const url = undoUrl(aurora, mine.conversationId, mine.messageId, mine.edit.editId);
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    expect((await undo(asAgent, url)).status).toBe(403);
    expect((await undo(core, url, { Authorization: `Bearer ${created.token}` })).status).toBe(401);
    expect((await undo(core, url, { Origin: ORIGIN })).status).toBe(401);
    expect(await databaseFingerprint(testDb.pool)).toEqual(before);
  });
});
