import { ActorId, ChatUndoEditResponse, DocLocation, ErrorResponse, SetBrainAbilityResponse, type ChatTaskEdit } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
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

const appFor = (apiCore: ApiCore) => createApp({ core: apiCore, ai: asAiResolver(TEST_AI), clock, config: TEST_CONFIG, logger: memoryLogger().logger });

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
  token = await loginOverHttp(appFor(core), 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const key = () => randomUUID();
const auth = () => ({ Authorization: `Bearer ${token}` });
const ctx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;

interface Asked {
  readonly conversationId: string;
  readonly messageId: string;
  readonly markdown: string;
  readonly edits: readonly ChatTaskEdit[];
}

async function ask(text: string): Promise<Asked> {
  const response = await appFor(core).request(`/workspaces/${aurora.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({ messageId: randomUUID(), text, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  const done = events.at(-1);
  if (start?.type !== 'start' || done?.type !== 'done') throw new Error('the conversation should finish');
  return { conversationId: start.conversationId, messageId: done.message.id, markdown: done.message.markdown, edits: done.message.edits ?? [] };
}

const undoUrl = (asked: Asked, editId: string) => `/workspaces/${aurora.id}/chat/conversations/${asked.conversationId}/messages/${asked.messageId}/edits/${editId}/undo`;
const undo = (apiCore: ApiCore, url: string, headers: Record<string, string> = auth()) => appFor(apiCore).request(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() } });
const putAbility = (body: unknown) =>
  appFor(core).request(`/workspaces/${aurora.id}/ai/brain-abilities`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key(), ...auth() },
    body: JSON.stringify(body),
  });

async function newTask(title: string) {
  const listId = aurora.lists[0]?.id;
  if (listId === undefined) throw new Error('no list');
  return (await core.createTask(ctx(), { listId, title }, key())).response;
}
const newDoc = async (title: string) => (await core.createDoc(ctx(), { title, location: DocLocation.parse({ kind: 'space', id: aurora.spaceIds[0] }), contentMd: 'Text.' }, key())).response;
const docsOf = async (taskId: string) => (await core.listTaskDocs(ctx(), taskId, {})).items.map((reference) => [reference.item.ref, reference.origins]);

describe('[api:chat-link-doc] the Brain links and unlinks a doc over HTTP', () => {
  it('[api:chat-link-doc] the conversation links and unlinks, the card is in the done event and in the re-read conversation, and the Undo by the route of the edits takes each one back', async () => {
    const task = await newTask('Task of the Brain');
    const doc = await newDoc('Plan of the Brain');

    const linked = await ask(`link the doc ${doc.ref} to the task ${task.ref}`);
    expect(linked.markdown).toBe(`I linked ${doc.ref} to ${task.ref}.`);
    expect(linked.edits).toEqual([
      expect.objectContaining({ ref: task.ref, taskId: task.id, state: 'applied', changes: [{ field: 'docLink', label: 'Linked doc', before: '—', after: `${doc.ref} · Plan of the Brain` }] }),
    ]);
    expect(await docsOf(task.id)).toEqual([[doc.ref, ['linked']]]);
    expect((await core.getTask(ctx(), task.id)).revision).toBe(1);
    const reread = await appFor(core).request(`/workspaces/${aurora.id}/chat/conversations/${linked.conversationId}`, { headers: auth() });
    expect(JSON.stringify(await reread.json())).toContain('"field":"docLink"');

    const undone = await undo(core, undoUrl(linked, linked.edits[0]?.editId ?? ''));
    expect(undone.status).toBe(200);
    expect(ChatUndoEditResponse.parse(await undone.json())).toEqual({ edit: { ...linked.edits[0], state: 'undone' } });
    expect(await docsOf(task.id)).toEqual([]);

    await core.createTaskDocLink(ctx(), task.id, { docId: doc.id }, key());
    const unlinked = await ask(`Unlink the doc ${doc.ref} from the task ${task.ref}.`);
    expect(unlinked.markdown).toBe(`I unlinked ${doc.ref} from ${task.ref}.`);
    expect(unlinked.edits[0]?.changes).toEqual([{ field: 'docLink', label: 'Linked doc', before: `${doc.ref} · Plan of the Brain`, after: '—' }]);
    expect(await docsOf(task.id)).toEqual([]);
    expect((await undo(core, undoUrl(unlinked, unlinked.edits[0]?.editId ?? ''))).status).toBe(200);
    expect(await docsOf(task.id)).toEqual([[doc.ref, ['linked']]]);
  });

  it('[api:chat-link-doc] a pair already linked, a doc that does not exist and a refusal of the core come back as the sentence of the tool, with no card and nothing written', async () => {
    const task = await newTask('Task of the refusals');
    const doc = await newDoc('Doc of the refusals');
    await core.createTaskDocLink(ctx(), task.id, { docId: doc.id }, key());

    const already = await ask(`link the doc ${doc.ref} to the task ${task.ref}`);
    expect(already.markdown).toBe(`I did nothing in ${task.ref}: The doc ${doc.ref} is already linked to the task ${task.ref}. Nothing was changed.`);
    const missing = await ask(`link the doc DOC-99999 to the task ${task.ref}`);
    expect(missing.markdown).toBe(`I did nothing in ${task.ref}: The doc DOC-99999 was not found. Nothing was changed.`);
    const notLinked = await ask(`unlink the doc ${(await newDoc('Another')).ref} from the task ${task.ref}`);
    expect(notLinked.markdown).toContain('is not linked');
    for (const asked of [already, missing, notLinked]) expect(asked.edits).toEqual([]);
    expect(await docsOf(task.id)).toEqual([[doc.ref, ['linked']]]);
  });

  it('[api:chat-link-doc] with the group of editing tasks turned off by the PUT the chat refuses without writing, and with it on again it links; the other groups do not matter', async () => {
    const task = await newTask('Task of the group');
    const doc = await newDoc('Doc of the group');

    const off = await putAbility({ group: 'edit_tasks', enabled: false });
    expect(off.status).toBe(200);
    expect(SetBrainAbilityResponse.parse(await off.json())).toBeDefined();
    const before = await databaseFingerprint(testDb.pool);
    const refused = await ask(`link the doc ${doc.ref} to the task ${task.ref}`);
    expect(refused.markdown).toBe(`I did nothing in ${task.ref}: This is turned off in Settings › AI. Nothing was changed.`);
    expect(refused.edits).toEqual([]);
    expect(await docsOf(task.id)).toEqual([]);
    const after = await databaseFingerprint(testDb.pool);
    for (const table of ['public.links', 'public.chat_task_edits']) expect(after[table], table).toBe(before[table]);

    expect((await putAbility({ group: 'edit_tasks', enabled: true })).status).toBe(200);
    expect((await ask(`link the doc ${doc.ref} to the task ${task.ref}`)).edits).toHaveLength(1);
    expect(await docsOf(task.id)).toEqual([[doc.ref, ['linked']]]);
  });

  it('[api:chat-link-doc] the Undo: the agent is 403, the MCP token and a request without a session are 401, another conversation is 404, and nothing is written', async () => {
    const task = await newTask('Task of the isolation');
    const doc = await newDoc('Isolation doc');
    const asked = await ask(`link the doc ${doc.ref} to the task ${task.ref}`);
    const url = undoUrl(asked, asked.edits[0]?.editId ?? '');
    const created = (await core.createConnection(ctx(), { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in created)) throw new Error('no token');
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    const before = await databaseFingerprint(testDb.pool);

    expect((await undo(asAgent, url)).status).toBe(403);
    expect((await undo(core, url, { Authorization: `Bearer ${created.token}` })).status).toBe(401);
    expect((await undo(core, url, { Origin: ORIGIN })).status).toBe(401);
    const other = await undo(core, `/workspaces/${aurora.id}/chat/conversations/${randomUUID()}/messages/${asked.messageId}/edits/${asked.edits[0]?.editId ?? ''}/undo`);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    expect(await databaseFingerprint(testDb.pool)).toEqual(before);
    expect(await docsOf(task.id)).toEqual([[doc.ref, ['linked']]]);
  });
});
