import { ErrorResponse, ItemReferencesOutput } from '@physalis/contracts';
import { createCore, extractLinks, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-12-10T12:00:00.000Z'));

let testDb: TestDb;
let core: ApiCore;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  const app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;
const ctx = () => ({ workspaceId: aurora.id, actorId: aurora.userActorId });

describe('[api:doc-references-http] the references panel of a doc over HTTP', () => {
  it('[api:doc-references-http] by id and by ref, kind=task, the page and the cursor', async () => {
    const [list] = aurora.lists;
    if (list === undefined) throw new Error('seed without a list');
    const doc = (await core.createDoc(ctx(), { title: 'Dashboard', location: { kind: 'space', id: aurora.spaceIds[0] } }, randomUUID())).response;
    const tasks = [];
    for (const title of ['One item', 'Two', 'Three']) tasks.push((await core.createTask(ctx(), { listId: list.id, title, descriptionMd: `Ver ${doc.ref}` }, randomUUID())).response);
    for (const task of tasks) await extractLinks(testDb.db, aurora.id, task.id);
    const citingDoc = (await core.createDoc(ctx(), { title: 'Another doc', location: { kind: 'space', id: aurora.spaceIds[0] }, contentMd: `About ${doc.ref}` }, randomUUID())).response;
    await extractLinks(testDb.db, aurora.id, citingDoc.id);
    const [first] = tasks;
    if (first === undefined) throw new Error('no task');
    await core.createTaskDocLink(ctx(), first.id, { docId: doc.id }, randomUUID());

    const byId = ItemReferencesOutput.parse(await (await api.get(`${base()}/docs/${doc.id}/references`)).json());
    const byRef = ItemReferencesOutput.parse(await (await api.get(`${base()}/docs/${doc.ref.toLowerCase()}/references`)).json());
    expect(byId.itemId).toBe(doc.id);
    expect(byId.total).toBe(4);
    expect(byId.items[0]).toMatchObject({ item: { kind: 'task', id: first.id }, origins: ['linked', 'mentioned_by'] });
    expect(byRef).toEqual(byId);

    const onlyTasks = ItemReferencesOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}/references?kind=task&limit=2`)).json());
    expect(onlyTasks.total).toBe(3);
    expect(onlyTasks.items).toHaveLength(2);
    expect(onlyTasks.items.every((reference) => reference.item.kind === 'task')).toBe(true);
    const rest = ItemReferencesOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}/references?kind=task&limit=2&cursor=${onlyTasks.nextCursor ?? ''}`)).json());
    expect(rest.nextCursor).toBeNull();
    expect([...onlyTasks.items, ...rest.items].map((reference) => reference.item.id).sort()).toEqual(tasks.map((task) => task.id).sort());

    const mismatch = await api.get(`${base()}/docs/${doc.ref}/references?kind=doc&cursor=${onlyTasks.nextCursor ?? ''}`);
    expect(mismatch.status).toBe(422);
    expect(ErrorResponse.parse(await mismatch.json()).error.details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    const taskAsDoc = await api.get(`${base()}/docs/${first.id}/references`);
    expect(taskAsDoc.status).toBe(404);
    expect(ErrorResponse.parse(await taskAsDoc.json()).error.details).toEqual({ resource: 'doc' });
  });
});
