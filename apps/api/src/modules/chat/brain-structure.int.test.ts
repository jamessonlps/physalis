import {
  ActorId,
  ChatUndoStructureActionResponse,
  DocLocation,
  ErrorResponse,
  ListAiProvidersOutput,
  SetBrainAbilityResponse,
  type ChatStructureAction,
  type HierarchyFolder,
  type HierarchySpace,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { loginOverHttp } from '../../../test-kit/contract-kit.ts';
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
const auth = () => ({ Authorization: `Bearer ${token}` });
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const ctxOf = (workspace: SeededWorkspace) => ({ workspaceId: workspace.id, actorId: workspace.userActorId });

interface Asked {
  readonly conversationId: string;
  readonly messageId: string;
  readonly markdown: string;
  readonly actions: readonly ChatStructureAction[];
}

async function ask(workspace: SeededWorkspace, text: string): Promise<Asked> {
  const response = await appFor(core).request(`/workspaces/${workspace.id}/chat/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth() },
    body: JSON.stringify({ messageId: randomUUID(), text, context: [], provider: 'fake', model: 'fake-chat' }),
  });
  expect(response.status).toBe(200);
  const { events } = await readSse(response);
  const start = events[0];
  const done = events.at(-1);
  if (start?.type !== 'start' || done?.type !== 'done') throw new Error('the conversation should finish');
  return { conversationId: start.conversationId, messageId: done.message.id, markdown: done.message.markdown, actions: done.message.structureActions ?? [] };
}

function onlyAction(asked: Asked): ChatStructureAction {
  expect(asked.actions, asked.markdown).toHaveLength(1);
  const [action] = asked.actions;
  if (action === undefined) throw new Error('the answer should carry the structure action');
  return action;
}

const undoUrl = (workspace: SeededWorkspace, asked: Asked, actionId: string) =>
  `/workspaces/${workspace.id}/chat/conversations/${asked.conversationId}/messages/${asked.messageId}/structure-actions/${actionId}/undo`;
const undo = (apiCore: ApiCore, url: string, headers: Record<string, string> = auth()) => appFor(apiCore).request(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': key() } });
const putAbility = (apiCore: ApiCore, workspace: SeededWorkspace, body: unknown, headers: Record<string, string> = auth()) =>
  appFor(apiCore).request(`/workspaces/${workspace.id}/ai/brain-abilities`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key(), ...headers },
    body: JSON.stringify(body),
  });

async function spaceOf(workspace: SeededWorkspace, spaceId: string): Promise<HierarchySpace> {
  const space = (await core.getHierarchy(ctxOf(workspace))).spaces.find((each) => each.id === spaceId);
  if (space === undefined) throw new Error('the space should be visible');
  return space;
}

function shapeOf(space: HierarchySpace): unknown {
  const folder = (each: HierarchyFolder): unknown => ({
    name: each.name,
    folders: each.folders.map(folder),
    lists: each.lists.map((list) => ({ name: list.name, docs: list.docs.map((doc) => doc.title) })),
    docs: each.docs.map((doc) => doc.title),
  });
  return { folders: space.folders.map(folder), lists: space.lists.map((list) => list.name), docs: space.docs.map((doc) => doc.title) };
}

describe('[api:brain-structure-acceptance] the structure by the Brain over HTTP', () => {
  it('[api:brain-structure-acceptance] the five steps of the fake, the cards in the re-read conversation and the undos that put everything back', async () => {
    const ctx = ctxOf(aurora);
    const tag = randomUUID().slice(0, 6);
    const names = { depot: `Depot ${tag}`, collection: `Collection ${tag}`, target: `Target ${tag}`, branch: `Branch ${tag}`, inner: `Leaf ${tag}`, loose: `Loose ${tag}`, other: `Other ${tag}`, created: `New ${tag}`, doc: `Minutes ${tag}` };
    const depot = (await core.createSpace(ctx, { name: names.depot }, key())).response.id;
    const collection = (await core.createSpace(ctx, { name: names.collection }, key())).response.id;
    await core.createFolder(ctx, { spaceId: collection, name: names.target }, key());
    const branch = (await core.createFolder(ctx, { spaceId: collection, name: names.branch }, key())).response.id;
    await core.createList(ctx, { spaceId: collection, folderId: branch, name: names.inner }, key());
    await core.createList(ctx, { spaceId: collection, name: names.loose }, key());
    await core.createList(ctx, { spaceId: collection, name: names.other }, key());
    await core.createDoc(ctx, { title: names.doc, location: DocLocation.parse({ kind: 'space', id: collection }), contentMd: 'Text.' }, key());
    const spacesBefore = (await core.getHierarchy(ctx)).spaces.map((space) => space.id);
    const collectionBefore = shapeOf(await spaceOf(aurora, collection));

    const created = await ask(aurora, `create the folder "${names.created}" in "${names.collection}"`);
    expect(created.markdown).toBe(`Done in "${names.created}".`);
    expect(onlyAction(created)).toMatchObject({ action: 'create_folder', nodeKind: 'folder', name: names.created, from: null, to: [names.collection], state: 'applied', nodeState: 'active' });
    const movedList = await ask(aurora, `move the list "${names.loose}" to "${names.created}"`);
    expect(onlyAction(movedList)).toMatchObject({ action: 'move_list', name: names.loose, from: [names.collection], to: [names.collection, names.created], reordered: false });
    const movedFolder = await ask(aurora, `move the folder "${names.branch}" to "${names.target}"`);
    expect(onlyAction(movedFolder)).toMatchObject({ action: 'move_folder', name: names.branch, from: [names.collection], to: [names.collection, names.target] });
    const movedDoc = await ask(aurora, `move the doc "${names.doc}" to "${names.created}"`);
    expect(onlyAction(movedDoc)).toMatchObject({ action: 'move_doc', nodeKind: 'doc', name: names.doc, from: [names.collection], to: [names.collection, names.created] });
    const reordered = await ask(aurora, `reorder the space "${names.depot}" after "${names.collection}"`);
    expect(onlyAction(reordered)).toMatchObject({ action: 'reorder_space', nodeKind: 'space', name: names.depot, from: null, to: null, reordered: true });

    expect(shapeOf(await spaceOf(aurora, collection))).toEqual({
      folders: [
        { name: names.target, folders: [{ name: names.branch, folders: [], lists: [{ name: names.inner, docs: [] }], docs: [] }], lists: [], docs: [] },
        { name: names.created, folders: [], lists: [{ name: names.loose, docs: [] }], docs: [names.doc] },
      ],
      lists: [names.other],
      docs: [],
    });
    const spacesAfter = (await core.getHierarchy(ctx)).spaces.map((space) => space.id);
    expect(spacesAfter.indexOf(depot)).toBeGreaterThan(spacesAfter.indexOf(collection));

    const read = await appFor(core).request(`/workspaces/${aurora.id}/chat/conversations/${movedFolder.conversationId}`, { headers: auth() });
    expect(JSON.stringify(await read.json())).toContain(`"actionId":"${onlyAction(movedFolder).actionId}"`);

    for (const [asked, nodeState] of [
      [reordered, 'active'],
      [movedDoc, 'active'],
      [movedFolder, 'active'],
      [movedList, 'active'],
      [created, 'archived'],
    ] as const) {
      const action = onlyAction(asked);
      const response = await undo(core, undoUrl(aurora, asked, action.actionId));
      expect(response.status, action.action).toBe(200);
      expect(ChatUndoStructureActionResponse.parse(await response.json()).action, action.action).toMatchObject({ actionId: action.actionId, state: 'undone', nodeState });
    }
    expect(shapeOf(await spaceOf(aurora, collection))).toEqual(collectionBefore);
    expect((await core.getHierarchy(ctx)).spaces.map((space) => space.id)).toEqual(spacesBefore);

    const again = await undo(core, undoUrl(aurora, created, onlyAction(created).actionId));
    expect(again.status).toBe(200);
  });

  it('[api:brain-structure-acceptance] the group turned off by the PUT makes the chat refuse without writing; turning it on again lets it write', async () => {
    const ctx = ctxOf(breeze);
    const empty = await appFor(core).request(`/workspaces/${breeze.id}/ai/providers`, { headers: auth() });
    expect(ListAiProvidersOutput.parse(await empty.json()).brainAbilities).toEqual({ editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true });

    const space = (await core.createSpace(ctx, { name: `Home ${randomUUID().slice(0, 6)}` }, key())).response.id;
    const name = (await spaceOf(breeze, space)).name;
    const off = await putAbility(core, breeze, { group: 'structure', enabled: false });
    expect(off.status).toBe(200);
    expect(SetBrainAbilityResponse.parse(await off.json()).brainAbilities.structure).toBe(false);
    const providers = await appFor(core).request(`/workspaces/${breeze.id}/ai/providers`, { headers: auth() });
    expect(ListAiProvidersOutput.parse(await providers.json()).brainAbilities.structure).toBe(false);

    const before = shapeOf(await spaceOf(breeze, space));
    const refused = await ask(breeze, `create the folder "Blocked" in "${name}"`);
    expect(refused.markdown).toBe('I did nothing in "Blocked": This is turned off in Settings › AI. Nothing was changed.');
    expect(refused.actions).toEqual([]);
    expect(shapeOf(await spaceOf(breeze, space))).toEqual(before);

    expect((await putAbility(core, breeze, { group: 'structure', enabled: true })).status).toBe(200);
    expect(onlyAction(await ask(breeze, `create the folder "Allowed" in "${name}"`))).toMatchObject({ action: 'create_folder', name: 'Allowed' });
  });

  it('[api:brain-structure-acceptance] the two new routes: 401 with the MCP token and without a session, 403 for an agent; another conversation is 404', async () => {
    const ctx = ctxOf(aurora);
    const spaceName = `Yard ${randomUUID().slice(0, 6)}`;
    await core.createSpace(ctx, { name: spaceName }, key());
    const asked = await ask(aurora, `create the folder "Corner" in "${spaceName}"`);
    const url = undoUrl(aurora, asked, onlyAction(asked).actionId);
    const created = (await core.createConnection(ctx, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in created)) throw new Error('no token');
    const mcp = { Authorization: `Bearer ${created.token}` };
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };

    expect((await undo(core, url, mcp)).status).toBe(401);
    expect((await undo(core, url, { Origin: ORIGIN })).status).toBe(401);
    expect((await undo(asAgent, url)).status).toBe(403);
    expect((await putAbility(core, aurora, { group: 'edit_docs', enabled: false }, mcp)).status).toBe(401);
    expect((await putAbility(core, aurora, { group: 'edit_docs', enabled: false }, { Origin: ORIGIN })).status).toBe(401);
    expect((await putAbility(asAgent, aurora, { group: 'edit_docs', enabled: false })).status).toBe(403);

    const other = await undo(core, `/workspaces/${aurora.id}/chat/conversations/${randomUUID()}/messages/${asked.messageId}/structure-actions/${onlyAction(asked).actionId}/undo`);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    const elsewhere = await undo(core, `/workspaces/${breeze.id}/chat/conversations/${asked.conversationId}/messages/${asked.messageId}/structure-actions/${onlyAction(asked).actionId}/undo`);
    expect(elsewhere.status).toBe(404);
    expect((await undo(core, url)).status).toBe(200);
  });
});
