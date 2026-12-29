import { CreateTaskDocLinkResponse, DeleteTaskLinkResponse, ErrorResponse, ItemReferencesOutput, ListTaskActivityOutput } from '@physalis/contracts';
import { createCore, extractLinks, type ApiCore } from '@physalis/core';
import { grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-12-10T12:00:00.000Z'));

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const ctx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function newTask(title: string, descriptionMd = '') {
  const [list] = aurora.lists;
  if (list === undefined) throw new Error('seed without a list');
  return (await core.createTask(ctx(), { listId: list.id, title, descriptionMd }, randomUUID())).response;
}

async function newDoc(title: string, contentMd = '') {
  return (await core.createDoc(ctx(), { title, location: { kind: 'space', id: aurora.spaceIds[0] }, contentMd }, randomUUID())).response;
}

describe('[api:task-docs-http] the docs of a task over HTTP, against the real core', () => {
  it('[api:task-docs-http] links, repeats with the key, lists the "Docs" section with the three origins by id and by ref, and unlinks', async () => {
    const linked = await newDoc('Specification');
    const task = await newTask('Implement', `Follows ${linked.ref}`);
    const citing = await newDoc('Minutes', `Decided ${task.ref}`);
    await extractLinks(testDb.db, aurora.id, task.id);
    await extractLinks(testDb.db, aurora.id, citing.id);

    const created = await api.post(`${base()}/tasks/${task.id}/docs`, 'link-doc-1', { docId: linked.id });
    expect(created.status).toBe(201);
    const link = CreateTaskDocLinkResponse.parse(await created.json());
    expect(link).toEqual({ id: link.id, taskId: task.id, doc: { kind: 'doc', id: linked.id, ref: linked.ref, title: 'Specification', location: { kind: 'space', id: aurora.spaceIds[0] } } });
    const replay = await api.post(`${base()}/tasks/${task.id}/docs`, 'link-doc-1', { docId: linked.id });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(CreateTaskDocLinkResponse.parse(await replay.json())).toEqual(link);

    const byId = ItemReferencesOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/docs`)).json());
    const byRef = ItemReferencesOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/docs?limit=1`)).json());
    expect(byId).toMatchObject({ itemId: task.id, total: 2, nextCursor: null });
    expect(byId.items.map((reference) => [reference.item.id, reference.origins, reference.linkId])).toEqual([
      [linked.id, ['linked', 'mentions'], link.id],
      [citing.id, ['mentioned_by'], null],
    ]);
    expect(byRef.items).toEqual(byId.items.slice(0, 1));
    const next = ItemReferencesOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/docs?limit=1&cursor=${byRef.nextCursor ?? ''}`)).json());
    expect(next.items).toEqual(byId.items.slice(1));

    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.at(-1)).toMatchObject({ operation: 'add_link', revision: null, detail: { kind: 'link', linkId: link.id, relation: 'related', otherKind: 'doc', ref: linked.ref } });

    const removed = await api.delete(`${base()}/tasks/${task.id}/docs/${link.id}`, 'remove-doc-1');
    expect(removed.status).toBe(200);
    expect(DeleteTaskLinkResponse.parse(await removed.json())).toEqual({ id: link.id });
    const again = await api.delete(`${base()}/tasks/${task.id}/docs/${link.id}`, 'remove-doc-1');
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
    const after = ItemReferencesOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/docs`)).json());
    expect(after.items.map((reference) => [reference.item.id, reference.origins, reference.linkId])).toEqual([
      [citing.id, ['mentioned_by'], null],
      [linked.id, ['mentions'], null],
    ]);
  });

  it('[api:task-docs-http] the errors: 404 for task, doc and link, 422 already_linked, links of another task and the ref on writes, and the agent refused', async () => {
    const task = await newTask('With errors');
    const doc = await newDoc('Target');
    const link = CreateTaskDocLinkResponse.parse(await (await api.post(`${base()}/tasks/${task.id}/docs`, randomUUID(), { docId: doc.id })).json());

    const repeated = await api.post(`${base()}/tasks/${task.id}/docs`, randomUUID(), { docId: doc.id });
    expect(repeated.status).toBe(422);
    expect((await errorOf(repeated)).details?.issues).toEqual([{ path: ['docId'], code: 'already_linked' }]);
    const missingDoc = await api.post(`${base()}/tasks/${task.id}/docs`, randomUUID(), { docId: randomUUID() });
    expect(missingDoc.status).toBe(404);
    expect((await errorOf(missingDoc)).details).toEqual({ resource: 'doc' });
    const missingTask = await api.post(`${base()}/tasks/${randomUUID()}/docs`, randomUUID(), { docId: doc.id });
    expect((await errorOf(missingTask)).details).toEqual({ resource: 'task' });
    const other = await newTask('Other');
    const notMine = await api.delete(`${base()}/tasks/${other.id}/docs/${link.id}`, randomUUID());
    expect(notMine.status).toBe(404);
    expect((await errorOf(notMine)).details).toEqual({ resource: 'link' });
    const byRef = await api.post(`${base()}/tasks/${task.ref}/docs`, randomUUID(), { docId: doc.ref });
    expect(byRef.status).toBe(422);
    expect((await errorOf(byRef)).details?.issues?.map((issue) => issue.path)).toEqual([['path', 'task']]);
    const docByRef = await api.post(`${base()}/tasks/${task.id}/docs`, randomUUID(), { docId: doc.ref });
    expect(docByRef.status).toBe(422);
    expect((await errorOf(docByRef)).details?.issues?.map((issue) => issue.path)).toEqual([['body', 'docId']]);
    const docAsTask = await api.get(`${base()}/tasks/${doc.id}/docs`);
    expect(docAsTask.status).toBe(404);

    const grant = await grantAgentSession(testDb.db, { ctx: ctx(), agentActorId: aurora.agentActorId });
    const headers = { Authorization: `Bearer ${grant.token}`, 'Idempotency-Key': randomUUID(), 'Content-Type': 'application/json' };
    const asToken = await app.request(`${base()}/tasks/${other.id}/docs`, { method: 'POST', headers, body: JSON.stringify({ docId: doc.id }) });
    expect(asToken.status).toBe(401);
    await expect(core.createTaskDocLink(grant.ctx, other.id, { docId: doc.id }, randomUUID())).rejects.toMatchObject({ error: { kind: 'forbidden' } });
    expect(ItemReferencesOutput.parse(await (await api.get(`${base()}/tasks/${other.id}/docs`)).json()).items).toEqual([]);
  });
});
