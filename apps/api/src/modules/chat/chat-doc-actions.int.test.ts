import { ActorId, ChatUndoDocActionResponse, DocLocation, ErrorResponse, type ChatDocAction } from '@physalis/contracts';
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

async function newDoc(workspace: SeededWorkspace): Promise<{ readonly id: string; readonly ref: string }> {
  const [spaceId] = workspace.spaceIds;
  const { response } = await core.createDoc({ workspaceId: workspace.id, actorId: workspace.userActorId }, { title: 'Brain minutes', location: DocLocation.parse({ kind: 'space', id: spaceId }), contentMd: 'Text.' }, key());
  return { id: response.id, ref: response.ref };
}

async function archiveOver(workspace: SeededWorkspace, ref: string): Promise<{ readonly conversationId: string; readonly messageId: string; readonly action: ChatDocAction }> {
  const response = await appFor(core).request(`/workspaces/${workspace.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({ messageId: randomUUID(), text: `archive ${ref}`, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  const done = events.at(-1);
  if (start?.type !== 'start' || done?.type !== 'done') throw new Error('the conversation should finish');
  const action = done.message.docActions?.[0];
  if (action === undefined) throw new Error('the response should carry the doc action');
  return { conversationId: start.conversationId, messageId: done.message.id, action };
}

const undoUrl = (workspace: SeededWorkspace, conversationId: string, messageId: string, actionId: string) =>
  `/workspaces/${workspace.id}/chat/conversations/${conversationId}/messages/${messageId}/doc-actions/${actionId}/undo`;
const undo = (apiCore: ApiCore, url: string, headers: Record<string, string> = auth()) => appFor(apiCore).request(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() } });

describe('[api:brain-doc-actions] the doc action of the Brain over HTTP', () => {
  it('[api:brain-doc-actions] the fake archives the doc in the answer and the undo of the person brings it back; the re-read conversation shows it undone', async () => {
    const doc = await newDoc(aurora);
    const { conversationId, messageId, action } = await archiveOver(aurora, doc.ref);
    expect(action).toMatchObject({ docId: doc.id, ref: doc.ref, action: 'archive', state: 'applied', docState: 'archived' });
    const ctx = { workspaceId: aurora.id, actorId: aurora.userActorId };
    expect((await core.listDocsInState(ctx, {}, 'archived')).items.map((item) => item.ref)).toContain(doc.ref);

    const response = await undo(core, undoUrl(aurora, conversationId, messageId, action.actionId));
    expect(response.status).toBe(200);
    expect(ChatUndoDocActionResponse.parse(await response.json())).toEqual({ action: { ...action, state: 'undone', docState: 'active' } });
    expect((await core.getDoc(ctx, doc.id)).ref).toBe(doc.ref);
    const read = await appFor(core).request(`/workspaces/${aurora.id}/chat/conversations/${conversationId}`, { headers: auth() });
    expect(JSON.stringify(await read.json())).toContain('"docState":"active"');
  });

  it('[api:brain-doc-actions] the conversation of another person, one from another workspace and a non-existent one get 404; the agent 403; the MCP token 401; nothing is written', async () => {
    const mine = await archiveOver(aurora, (await newDoc(aurora)).ref);
    const { actor } = await createUserActor(testDb.db, { workspaceId: aurora.id });
    const theirs = (await core.createConversation({ workspaceId: aurora.id, actorId: actor.id }, {}, key())).response.id;
    const ofBreeze = await archiveOver(breeze, (await newDoc(breeze)).ref);
    const created = (await core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in created)) throw new Error('no token');
    const before = await databaseFingerprint(testDb.pool);

    for (const url of [
      undoUrl(aurora, theirs, mine.messageId, mine.action.actionId),
      undoUrl(aurora, randomUUID(), mine.messageId, mine.action.actionId),
      undoUrl(aurora, ofBreeze.conversationId, ofBreeze.messageId, ofBreeze.action.actionId),
      undoUrl(breeze, mine.conversationId, mine.messageId, mine.action.actionId),
    ]) {
      const response = await undo(core, url);
      expect(response.status, url).toBe(404);
      expect((await errorOf(response)).details, url).toEqual({ resource: 'conversation' });
    }
    const otherAction = await undo(core, undoUrl(aurora, mine.conversationId, mine.messageId, ofBreeze.action.actionId));
    expect(otherAction.status).toBe(404);
    expect((await errorOf(otherAction)).details).toEqual({ resource: 'chat_message' });

    const url = undoUrl(aurora, mine.conversationId, mine.messageId, mine.action.actionId);
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    expect((await undo(asAgent, url)).status).toBe(403);
    expect((await undo(core, url, { Authorization: `Bearer ${created.token}` })).status).toBe(401);
    expect((await undo(core, url, { Origin: ORIGIN })).status).toBe(401);
    expect(await databaseFingerprint(testDb.pool)).toEqual(before);
  });
});
