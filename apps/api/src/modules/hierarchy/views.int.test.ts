import { DeleteViewResponse, ErrorResponse, ListViewsOutput, Tag, View, type ViewOptions } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-17T12:00:00.000Z'));

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  const app = createContractApp(createCore(testDb.db), clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const options = (patch: Record<string, unknown> = {}) => ({
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
  ...patch,
});

describe('[api:views-end-to-end] saved views over HTTP, against the real core', () => {
  it('[api:views-end-to-end] create, save, conflict 409, unknown tag 422, deleting the tag prunes the view, and deleting the view', async () => {
    const list = aurora.lists[0];
    if (list === undefined) throw new Error('seed without a list');
    const url = `${base()}/lists/${list.id}/views`;
    const tag = Tag.parse(await (await api.post(`${base()}/tags`, 'view-tag-1', { name: 'For the view', color: 'blue' })).json()).id;

    const unknown = await api.post(url, 'view-create-0', { kind: 'list', name: 'Invalid', options: options({ tagIds: ['019a0000-0000-7000-8000-00000000dead'] }) });
    expect(unknown.status).toBe(422);
    expect((await errorOf(unknown)).details).toEqual({ issues: [{ path: ['options', 'tagIds', 0], code: 'unknown_tag' }] });

    const created = await api.post(url, 'view-create-1', { kind: 'board', name: '  My view ', options: options({ tagIds: [tag] }) });
    expect(created.status).toBe(201);
    const view = View.parse(await created.json());
    expect(view).toMatchObject({ kind: 'board', name: 'My view', builtIn: false, revision: 1 });
    const replay = await api.post(url, 'view-create-1', { kind: 'board', name: '  My view ', options: options({ tagIds: [tag] }) });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(View.parse(await replay.json())).toEqual(view);

    const saved = await api.patch(`${url}/${view.id}`, 'view-save-1', { expectedRevision: 1, options: options({ tagIds: [tag], sort: 'due' }) });
    expect(saved.status).toBe(200);
    expect(View.parse(await saved.json())).toMatchObject({ revision: 2, options: { sort: 'due' } });
    const stale = await api.patch(`${url}/${view.id}`, 'view-save-2', { expectedRevision: 1, name: 'Old' });
    expect(stale.status).toBe(409);
    expect((await errorOf(stale)).details).toEqual({ reason: 'revision' });

    const origin = await api.put(`${base()}/lists/${list.id}/origin-views`, 'view-source-1', { kind: 'list', expectedRevision: null, options: options() });
    expect(origin.status).toBe(200);
    expect(View.parse(await origin.json())).toMatchObject({ name: 'List', builtIn: true, revision: 1 });
    const again = await api.put(`${base()}/lists/${list.id}/origin-views`, 'view-source-2', { kind: 'list', expectedRevision: null, options: options() });
    expect(again.status).toBe(409);

    const removedTag = await api.delete(`${base()}/tags/${tag}`, 'view-tag-2');
    expect(removedTag.status).toBe(200);
    const listed = ListViewsOutput.parse(await (await api.get(url)).json());
    expect(listed.items.map((item) => item.name)).toEqual(['List', 'My view']);
    const pruned = listed.items.find((item) => item.id === view.id);
    expect(pruned).toMatchObject({ revision: 3 });
    const prunedOptions: ViewOptions | undefined = pruned?.options;
    expect(prunedOptions?.tagIds).toEqual([]);
    expect(prunedOptions?.sort).toBe('due');

    const originId = listed.items.find((item) => item.builtIn)?.id ?? '';
    const rename = await api.patch(`${url}/${originId}`, 'view-name-1', { expectedRevision: 1, name: 'Another' });
    expect(rename.status).toBe(422);
    expect((await errorOf(rename)).details).toEqual({ issues: [{ path: ['viewId'], code: 'built_in_view' }] });

    const deleted = await api.delete(`${url}/${view.id}`, 'view-delete-1');
    expect(deleted.status).toBe(200);
    expect(DeleteViewResponse.parse(await deleted.json())).toEqual({ id: view.id });
    expect(ListViewsOutput.parse(await (await api.get(url)).json()).items.map((item) => item.name)).toEqual(['List']);
    const missing = await api.delete(`${url}/${view.id}`, 'view-delete-2');
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'view' });
  });
});
