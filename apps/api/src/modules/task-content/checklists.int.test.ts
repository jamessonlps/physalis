import { Checklist, DeleteChecklistResponse, ErrorResponse, ListChecklistsOutput, ListTasksOutput, ListTaskActivityOutput, TaskOutput } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, createTaskViaCore, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-06T12:00:00.000Z'));
const SECRET = 'confidential-title-of-checklist-end-to-end';

let testDb: TestDb;
let api: ContractClient;
let aurora: SeededWorkspace;
let logs: ReturnType<typeof memoryLogger>;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  logs = memoryLogger();
  const app = createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: logs.logger });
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

async function newTask(title: string) {
  const list = aurora.lists[0];
  if (list === undefined) throw new Error('seed without a list');
  return createTaskViaCore(testDb.db, { workspaceId: aurora.id, actorId: aurora.userActorId, listId: list.id, title });
}

async function progressInList(listId: string, taskId: string): Promise<string | undefined> {
  const page = ListTasksOutput.parse(await (await api.get(`${base()}/lists/${listId}/tasks?limit=100`)).json());
  const found = page.items.find((item) => item.id === taskId);
  return found === undefined ? undefined : `${String(found.checklist.closed)}/${String(found.checklist.total)}`;
}

describe('[api:checklists-end-to-end] the checklists over HTTP, against the real core', () => {
  it('[api:checklists-end-to-end] create, add items, check, reorder, read by ref, delete and repeat the key, without changing the revision of the task and without the text in any log line', async () => {
    const task = await newTask('Task of the checklists');
    const url = `${base()}/tasks/${task.id}/checklists`;

    const created = await api.post(url, 'cl-1', { title: `${SECRET} list` });
    expect(created.status).toBe(201);
    const checklist = Checklist.parse(await created.json());
    expect(checklist).toMatchObject({ title: `${SECRET} list`, items: [] });
    const replay = await api.post(url, 'cl-1', { title: `${SECRET} list` });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Checklist.parse(await replay.json())).toEqual(checklist);

    const itemsUrl = `${base()}/checklists/${checklist.id}/items`;
    const first = await api.post(itemsUrl, 'cl-2', { text: `${SECRET} one` });
    expect(first.status).toBe(201);
    await api.post(itemsUrl, 'cl-3', { text: 'two' });
    const third = Checklist.parse(await (await api.post(itemsUrl, 'cl-4', { text: 'three' })).json());
    expect(third.items.map((item) => item.text)).toEqual([`${SECRET} one`, 'two', 'three']);
    const [one, two, three] = third.items;
    if (one === undefined || two === undefined || three === undefined) throw new Error('items missing');

    const marked = await api.patch(`${itemsUrl}/${two.id}`, 'cl-5', { done: true });
    expect(marked.status).toBe(200);
    expect(Checklist.parse(await marked.json()).items.map((item) => item.done)).toEqual([false, true, false]);
    expect(await progressInList(task.listId, task.id)).toBe('1/3');

    const reordered = await api.put(`${itemsUrl}/order`, 'cl-6', { itemIds: [three.id, one.id, two.id] });
    expect(reordered.status).toBe(200);
    expect(Checklist.parse(await reordered.json()).items.map((item) => item.id)).toEqual([three.id, one.id, two.id]);
    const renamedItem = await api.patch(`${itemsUrl}/${one.id}`, 'cl-7', { text: 'one renamed' });
    expect(Checklist.parse(await renamedItem.json()).items.map((item) => item.text)).toEqual(['three', 'one renamed', 'two']);
    const renamed = await api.patch(`${base()}/checklists/${checklist.id}`, 'cl-8', { title: 'Final review' });
    expect(Checklist.parse(await renamed.json()).title).toBe('Final review');

    const byRef = ListChecklistsOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/checklists`)).json());
    expect(byRef.taskId).toBe(task.id);
    expect(byRef.items.map((item) => [item.title, item.items.map((entry) => entry.text)])).toEqual([['Final review', ['three', 'one renamed', 'two']]]);

    const removedItem = await api.delete(`${itemsUrl}/${three.id}`, 'cl-9');
    expect(Checklist.parse(await removedItem.json()).items.map((item) => item.id)).toEqual([one.id, two.id]);
    expect(await progressInList(task.listId, task.id)).toBe('1/2');
    const deleted = await api.delete(`${base()}/checklists/${checklist.id}`, 'cl-10');
    expect(DeleteChecklistResponse.parse(await deleted.json())).toEqual({ id: checklist.id });
    expect((await api.delete(`${base()}/checklists/${checklist.id}`, 'cl-10')).headers.get('Idempotency-Replayed')).toBe('true');
    expect(ListChecklistsOutput.parse(await (await api.get(url)).json()).items).toEqual([]);
    expect(await progressInList(task.listId, task.id)).toBe('0/0');

    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).revision).toBe(task.revision);
    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.map((entry) => entry.operation).filter((operation) => operation.includes('checklist'))).toEqual([
      'create_checklist',
      'add_checklist_item',
      'add_checklist_item',
      'add_checklist_item',
      'update_checklist_item',
      'reorder_checklist_items',
      'update_checklist_item',
      'rename_checklist',
      'delete_checklist_item',
      'delete_checklist',
    ]);
    expect(history.items.find((entry) => entry.operation === 'create_checklist')?.detail).toMatchObject({ kind: 'checklist', title: `${SECRET} list` });
    expect(logs.lines.length).toBeGreaterThan(0);
    expect(logs.text()).not.toContain('confidential');
  });

  it('[api:checklists-end-to-end] order_mismatch comes in the error format of the API and writes nothing; an item from another checklist, an archived task, a deleted one and a key used by another request', async () => {
    const task = await newTask('Task with checklist errors');
    const url = `${base()}/tasks/${task.id}/checklists`;
    const checklist = Checklist.parse(await (await api.post(url, 'er-1', { title: 'Main' })).json());
    const other = Checklist.parse(await (await api.post(url, 'er-2', { title: 'Another' })).json());
    const itemsUrl = `${base()}/checklists/${checklist.id}/items`;
    const full = Checklist.parse(await (await api.post(itemsUrl, 'er-3', { text: 'a' })).json());
    const withB = Checklist.parse(await (await api.post(itemsUrl, 'er-4', { text: 'b' })).json());
    const foreign = Checklist.parse(await (await api.post(`${base()}/checklists/${other.id}/items`, 'er-5', { text: 'x' })).json());
    const [a, b] = withB.items;
    const [x] = foreign.items;
    if (a === undefined || b === undefined || x === undefined) throw new Error('items missing');

    const missing = await api.put(`${itemsUrl}/order`, 'er-6', { itemIds: [a.id] });
    const extra = await api.put(`${itemsUrl}/order`, 'er-7', { itemIds: [a.id, b.id, x.id] });
    const repeated = await api.put(`${itemsUrl}/order`, 'er-8', { itemIds: [a.id, a.id] });
    const clash = await api.post(url, 'er-1', { title: 'Another title' });
    const elsewhere = await api.patch(`${itemsUrl}/${x.id}`, 'er-9', { done: true });
    const empty = await api.patch(`${itemsUrl}/${a.id}`, 'er-10', {});
    await api.delete(`${itemsUrl}/${b.id}`, 'er-11');
    const gone = await api.delete(`${itemsUrl}/${b.id}`, 'er-12');

    for (const response of [missing, extra, repeated]) {
      expect(response.status).toBe(422);
      expect((await errorOf(response)).details).toEqual({ issues: [{ path: ['itemIds'], code: 'order_mismatch' }] });
    }
    expect(clash.status).toBe(409);
    expect(elsewhere.status).toBe(404);
    expect((await errorOf(elsewhere)).details).toEqual({ resource: 'checklist_item' });
    expect((await errorOf(empty)).details).toEqual({ issues: [{ path: [], code: 'empty_changes' }] });
    expect(gone.status).toBe(404);
    expect(ListChecklistsOutput.parse(await (await api.get(url)).json()).items.map((item) => item.items.map((entry) => entry.text))).toEqual([['a'], ['x']]);
    expect(full.items).toHaveLength(1);

    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [task.id]);
    const archived = await api.post(itemsUrl, 'er-13', { text: 'on the archived one' });
    const readArchived = await api.get(url);
    expect((await errorOf(archived)).details).toEqual({ issues: [{ path: ['taskId'], code: 'task_archived' }] });
    expect(readArchived.status).toBe(404);
    expect((await errorOf(await api.get(`${base()}/tasks/TASK-999999/checklists`))).details).toEqual({ resource: 'task' });
    expect(logs.text()).not.toContain('on the archived one');
  });

  it('[api:checklists-end-to-end] without Idempotency-Key the writes get 422, and the summary progress shows up in the list and in the search', async () => {
    const task = await newTask('Task with checklist summary');
    const url = `${base()}/tasks/${task.id}/checklists`;
    const noKey = await api.post(url, undefined, { title: 'no key' });
    const checklist = Checklist.parse(await (await api.post(url, 'rs-1', { title: 'With key' })).json());
    await api.post(`${base()}/checklists/${checklist.id}/items`, 'rs-2', { text: 'a' });

    const search = await api.get(`${base()}/search/tasks?q=${encodeURIComponent('Task with checklist summary')}`);
    const body: unknown = await search.json();

    expect(noKey.status).toBe(422);
    expect(await progressInList(task.listId, task.id)).toBe('0/1');
    expect(JSON.stringify(body)).toContain('"checklist":{"total":1,"closed":0}');
  });
});
