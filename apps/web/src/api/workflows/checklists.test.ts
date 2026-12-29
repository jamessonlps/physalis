import { it, expect, describe, vi } from 'vitest';
import { Checklist } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';

import { createApiClient, type ApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { deleteChecklist } from '../endpoints/checklists';
import { toChecklist } from '../mappers/checklists';
import { checklistKeys, keysAffectedByChecklistWrite } from '../query-keys/checklist';
import { queryKeys, keysAffectedByTaskWrite } from '../query-keys/index';
import {
  fetchChecklists,
  createChecklist,
  renameChecklist,
  addChecklistItem,
  updateChecklistItem,
  deleteChecklistItem,
  reorderChecklistItems,
  editChecklistsData,
  unusedItemId,
  withChecklist,
  withNewItems,
  createChecklistQueue,
  applyChecklist,
  isOrderMismatch,
  type ChecklistsData,
  type ChecklistEnv,
} from './checklists';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const TASK = '00000000-0000-4000-8000-000000000101';
const OTHER_TASK = '00000000-0000-4000-8000-000000000102';
const LIST_A = '00000000-0000-4000-8000-000000007001';
const LIST_B = '00000000-0000-4000-8000-000000007002';
const I1 = '00000000-0000-4000-8000-000000007101';
const I2 = '00000000-0000-4000-8000-000000007102';
const I3 = '00000000-0000-4000-8000-000000007103';
const NEW_ITEM = '00000000-0000-4000-8000-000000007199';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function harness(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      };
      calls.push(call);
      return Promise.resolve(handler(call));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function apiError(status: number, code: string, details: Record<string, unknown> = {}) {
  return json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

const item = (id: string, text: string, done = false) => ({ id, text, done });
const api1 = { id: LIST_A, title: 'Review', items: [item(I1, 'a'), item(I2, 'b', true), item(I3, 'c')] };
const ui1 = { id: LIST_A, title: 'Review', items: [item(I1, 'a'), item(I2, 'b', true), item(I3, 'c')] };
const ui2 = { id: LIST_B, title: 'Delivery', items: [item(NEW_ITEM, 'x')] };
const data = (): ChecklistsData => ({ taskId: TASK, items: [ui1, ui2] });
const path = (...segments: string[]) => `/api/workspaces/${WS}/${segments.join('/')}`;

describe('[web-api:checklists] checklists client', () => {
  it('[web-api:checklists] reads the task’s checklists by ref or id, with the taskId and the items in the API order', async () => {
    const { api, calls } = harness(() => json(200, { taskId: TASK, items: [api1] }));

    const byRef = await fetchChecklists(api, WS, 'TASK-7');
    const byId = await fetchChecklists(api, WS, TASK);

    expect(byRef).toEqual({ taskId: TASK, items: [ui1] });
    expect(byId).toEqual(byRef);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', path('tasks', 'TASK-7', 'checklists')],
      ['GET', path('tasks', TASK, 'checklists')],
    ]);
    expect(toChecklist(Checklist.parse({ ...api1, items: [] }))).toEqual({ id: LIST_A, title: 'Review', items: [] });
  });

  it('[web-api:checklists] each of the eight writes builds the method, the path, the body and the Idempotency-Key, and returns the checklist as the API left it', async () => {
    const { api, calls } = harness((call) => (call.method === 'DELETE' && call.url.endsWith(LIST_A) ? json(200, { id: LIST_A }) : json(call.method === 'POST' ? 201 : 200, api1)));

    const created = await createChecklist(api, WS, TASK, 'Review');
    const renamed = await renameChecklist(api, WS, LIST_A, 'Review 2');
    const added = await addChecklistItem(api, WS, LIST_A, 'new');
    const checked = await updateChecklistItem(api, WS, LIST_A, I1, { done: true });
    const edited = await updateChecklistItem(api, WS, LIST_A, I1, { text: 'a2' });
    const removed = await deleteChecklistItem(api, WS, LIST_A, I1);
    const reordered = await reorderChecklistItems(api, WS, LIST_A, [I3, I2, I1]);
    await deleteChecklist(api, WS, LIST_A);

    for (const checklist of [created, renamed, added, checked, edited, removed, reordered]) expect(checklist).toEqual(ui1);
    expect(calls.map((call) => [call.method, call.url, call.body, call.key])).toEqual([
      ['POST', path('tasks', TASK, 'checklists'), { title: 'Review' }, 'key-1'],
      ['PATCH', path('checklists', LIST_A), { title: 'Review 2' }, 'key-2'],
      ['POST', path('checklists', LIST_A, 'items'), { text: 'new' }, 'key-3'],
      ['PATCH', path('checklists', LIST_A, 'items', I1), { done: true }, 'key-4'],
      ['PATCH', path('checklists', LIST_A, 'items', I1), { text: 'a2' }, 'key-5'],
      ['DELETE', path('checklists', LIST_A, 'items', I1), undefined, 'key-6'],
      ['PUT', path('checklists', LIST_A, 'items', 'order'), { itemIds: [I3, I2, I1] }, 'key-7'],
      ['DELETE', path('checklists', LIST_A), undefined, 'key-8'],
    ]);
  });

  it('[web-api:checklists] a response outside the contract (an item without the mark) does not reach the screen, and the API error comes out typed', async () => {
    const broken = harness(() => json(200, { taskId: TASK, items: [{ id: LIST_A, title: 'x', items: [{ id: I1, text: 'a' }] }] }));
    const refused = harness(() => apiError(404, 'not_found', { resource: 'checklist' }));

    expect(await rejectionOf(fetchChecklists(broken.api, WS, TASK))).toMatchObject({ kind: 'invalid-response' });
    const error = await rejectionOf(renameChecklist(refused.api, WS, LIST_A, 'x'));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'not-found', resource: 'checklist', traceId: TRACE });
  });

  it('[web-api:checklists] the keys change with the workspace and the task, sit under the task’s key, and a write invalidates the row progress', () => {
    expect(checklistKeys.task(WS, 'TASK-7')).toEqual([...queryKeys.task(WS, 'TASK-7'), 'checklists']);
    expect(checklistKeys.task(WS, 'TASK-7')).not.toEqual(checklistKeys.task(OTHER_WS, 'TASK-7'));
    expect(checklistKeys.task(WS, 'TASK-7')).not.toEqual(checklistKeys.task(WS, 'TASK-8'));
    expect(checklistKeys.isTaskKey(checklistKeys.task(WS, 'TASK-7'))).toBe(true);
    expect(checklistKeys.isTaskKey(queryKeys.subtasks(WS, 'TASK-7'))).toBe(false);
    expect(checklistKeys.isTaskKey(queryKeys.task(WS, 'TASK-7'))).toBe(false);
    expect(checklistKeys.task(WS, 'TASK-7').slice(0, 3)).toEqual([...queryKeys.tasks(WS)]);
    const keys = keysAffectedByChecklistWrite(WS);
    expect(keys).toEqual(keysAffectedByTaskWrite(WS));
    expect(keys).toContainEqual(queryKeys.lists(WS));
    expect(keys).toContainEqual(queryKeys.myWorkAll(WS));
    expect(keys).toContainEqual(queryKeys.searches(WS));
  });
});

describe('[web-api:optimistic-checklist] the rule on the cached data', () => {
  it('[web-api:optimistic-checklist] checking, renaming an item, deleting an item, reordering and renaming the checklist change the cache at once, without touching the other checklists', () => {
    const source = data();
    const toggled = editChecklistsData(source, LIST_A, { kind: 'toggle-item', itemId: I1, done: true }, unusedItemId);
    const renamedItem = editChecklistsData(source, LIST_A, { kind: 'rename-item', itemId: I3, text: 'c2' }, unusedItemId);
    const removedItem = editChecklistsData(source, LIST_A, { kind: 'delete-item', itemId: I2 }, unusedItemId);
    const reordered = editChecklistsData(source, LIST_A, { kind: 'reorder-items', itemIds: [I3, I1, I2] }, unusedItemId);
    const renamed = editChecklistsData(source, LIST_A, { kind: 'rename', title: 'New' }, unusedItemId);

    expect(toggled.items[0]?.items.map((entry) => entry.done)).toEqual([true, true, false]);
    expect(renamedItem.items[0]?.items.map((entry) => entry.text)).toEqual(['a', 'b', 'c2']);
    expect(removedItem.items[0]?.items.map((entry) => entry.id)).toEqual([I1, I3]);
    expect(reordered.items[0]?.items.map((entry) => entry.id)).toEqual([I3, I1, I2]);
    expect(renamed.items.map((checklist) => checklist.title)).toEqual(['New', 'Delivery']);
    for (const result of [toggled, renamedItem, removedItem, reordered, renamed]) {
      expect(result.taskId).toBe(TASK);
      expect(result.items[1]).toBe(ui2);
    }
    expect(source).toEqual(data());
  });

  it('[web-api:optimistic-checklist] deleting removes the checklist; what is not in the data leaves everything as it is; the new item is only born with the id that is given', () => {
    const source = data();

    expect(editChecklistsData(source, LIST_A, { kind: 'delete' }, unusedItemId).items.map((checklist) => checklist.id)).toEqual([LIST_B]);
    expect(editChecklistsData(source, 'other', { kind: 'delete' }, unusedItemId)).toBe(source);
    const added = editChecklistsData(source, LIST_B, { kind: 'add-item', text: 'y' }, () => 'test-id');
    expect(added.items[1]?.items).toEqual([item(NEW_ITEM, 'x'), item('test-id', 'y')]);
    expect(unusedItemId).toThrow('id the API returns');
  });

  it('[web-api:optimistic-checklist] the server response comes in without undoing what the person already changed: a new checklist at the end (once only) and new items at the end of the checklist', () => {
    const source: ChecklistsData = { taskId: TASK, items: [{ ...ui1, items: [item(I1, 'a', true), item(I2, 'b')] }] };
    const created = { id: LIST_B, title: 'New', items: [] };

    const withNew = withChecklist(source, created);
    expect(withNew.items.map((checklist) => checklist.id)).toEqual([LIST_A, LIST_B]);
    expect(withChecklist(withNew, created)).toBe(withNew);

    const answered = { ...ui1, items: [item(I1, 'a'), item(I2, 'b'), item(I3, 'c')] };
    const afterAdd = withNewItems(source, answered);
    expect(afterAdd.items[0]?.items).toEqual([item(I1, 'a', true), item(I2, 'b'), item(I3, 'c')]);
    expect(withNewItems(afterAdd, answered)).toBe(afterAdd);
    expect(withNewItems(source, { ...ui1, id: LIST_B })).toBe(source);
  });
});

describe('[web-api:optimistic-checklist] the queue per task', () => {
  it('[web-api:optimistic-checklist] the writes for the same task go out one after the other, in click order; another task does not wait', async () => {
    const queue = createChecklistQueue();
    const log: string[] = [];
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();

    const a = queue.run(TASK, () => {
      log.push('a starts');
      return first.promise;
    });
    const b = queue.run(TASK, () => {
      log.push('b starts');
      return second.promise;
    });
    const other = queue.run(OTHER_TASK, () => {
      log.push('another starts');
      return Promise.resolve('another');
    });

    expect(await other).toBe('another');
    expect(log).toEqual(['a starts', 'another starts']);
    expect([queue.pending(TASK), queue.pending(OTHER_TASK)]).toEqual([2, 0]);
    first.resolve('a');
    expect(await a).toBe('a');
    await vi.waitFor(() => {
      expect(log).toEqual(['a starts', 'another starts', 'b starts']);
    });
    second.resolve('b');
    expect(await b).toBe('b');
    expect(queue.pending(TASK)).toBe(0);
  });

  it('[web-api:optimistic-checklist] one write’s error does not stop the following ones, and whoever asked gets the error', async () => {
    const queue = createChecklistQueue();

    const failed = queue.run(TASK, () => Promise.reject(new Error('failed')));
    const next = queue.run(TASK, () => Promise.resolve('went on'));

    await expect(failed).rejects.toThrow('failed');
    expect(await next).toBe('went on');
    expect(queue.pending(TASK)).toBe(0);
  });
});

function setup(handler: (call: Call) => Response | Promise<Response>, options: { cached?: boolean } = {}) {
  const queryClient = new QueryClient();
  if (options.cached !== false) {
    queryClient.setQueryData(checklistKeys.task(WS, 'TASK-7'), data());
    queryClient.setQueryData(checklistKeys.task(WS, TASK), data());
  }
  queryClient.setQueryData(checklistKeys.task(WS, 'TASK-8'), { taskId: OTHER_TASK, items: [ui2] });
  queryClient.getQueryCache().build(queryClient, { queryKey: checklistKeys.task(WS, 'TASK-9') });
  const invalidate = vi.fn();
  const queue = createChecklistQueue();
  const { api, calls } = harness(handler);
  const env = (client: ApiClient = api): ChecklistEnv => ({ client, queryClient, queue, workspaceId: WS, invalidate });
  const cached = (ref = 'TASK-7') => queryClient.getQueryData<ChecklistsData>(checklistKeys.task(WS, ref));
  return { env, calls, invalidate, cached, queue };
}

describe('[web-api:optimistic-checklist] the screen’s write', () => {
  it('[web-api:optimistic-checklist] checking changes the cache at once (in the task’s two queries, and only there), the write goes out through the queue, and the screen re-reads once, afterwards', async () => {
    const answer = Promise.withResolvers<Response>();
    const { env, calls, invalidate, cached } = setup(() => answer.promise);

    const result = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'toggle-item', itemId: I1, done: true } });

    expect(cached()?.items[0]?.items[0]?.done).toBe(true);
    expect(cached(TASK)?.items[0]?.items[0]?.done).toBe(true);
    expect(cached('TASK-8')?.items).toEqual([ui2]);
    expect(invalidate).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    answer.resolve(json(200, { ...api1, items: [item(I1, 'a', true), item(I2, 'b', true), item(I3, 'c')] }));

    expect(await result).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ method: 'PATCH', url: path('checklists', LIST_A, 'items', I1), body: { done: true } });
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:optimistic-checklist] renaming an item, deleting an item, reordering and renaming the checklist also change the cache before the response and send the right request', async () => {
    const { env, calls, cached, invalidate } = setup(() => json(200, api1));
    const edit = (change: Parameters<typeof applyChecklist>[2]) => applyChecklist(env(), TASK, change);
    const pending = [
      edit({ kind: 'edit', checklistId: LIST_A, edit: { kind: 'rename-item', itemId: I3, text: 'c2' } }),
      edit({ kind: 'edit', checklistId: LIST_A, edit: { kind: 'delete-item', itemId: I2 } }),
      edit({ kind: 'edit', checklistId: LIST_A, edit: { kind: 'reorder-items', itemIds: [I3, I1] } }),
      edit({ kind: 'edit', checklistId: LIST_A, edit: { kind: 'rename', title: 'New' } }),
    ];

    expect(cached()?.items[0]).toEqual({ id: LIST_A, title: 'New', items: [item(I3, 'c2'), item(I1, 'a')] });
    expect((await Promise.all(pending)).every((outcome) => outcome.ok)).toBe(true);
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['PATCH', path('checklists', LIST_A, 'items', I3), { text: 'c2' }],
      ['DELETE', path('checklists', LIST_A, 'items', I2), undefined],
      ['PUT', path('checklists', LIST_A, 'items', 'order'), { itemIds: [I3, I1] }],
      ['PATCH', path('checklists', LIST_A), { title: 'New' }],
    ]);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:optimistic-checklist] the queue is per task and in order: the second request only goes out after the first’s response, and the screen re-reads only when the queue empties', async () => {
    const first = Promise.withResolvers<Response>();
    const { env, calls, invalidate } = setup((call) => (calls.length === 1 && call.method === 'PATCH' ? first.promise : json(200, api1)));

    const one = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'toggle-item', itemId: I1, done: true } });
    const two = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'toggle-item', itemId: I3, done: true } });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(calls).toHaveLength(1);
    first.resolve(json(200, api1));
    await Promise.all([one, two]);

    expect(calls.map((call) => call.body)).toEqual([{ done: true }, { done: true }]);
    expect(calls.map((call) => call.url)).toEqual([path('checklists', LIST_A, 'items', I1), path('checklists', LIST_A, 'items', I3)]);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:optimistic-checklist] creating, adding an item and deleting the checklist wait for the response: the cache only changes when it arrives, and the response puts in what came', async () => {
    const created = Promise.withResolvers<Response>();
    const added = Promise.withResolvers<Response>();
    const deleted = Promise.withResolvers<Response>();
    const { env, calls, cached, invalidate } = setup((call) => {
      if (call.method === 'POST' && call.url.endsWith('/checklists')) return created.promise;
      if (call.method === 'POST') return added.promise;
      return deleted.promise;
    });

    const create = applyChecklist(env(), TASK, { kind: 'add', title: 'New' });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(cached()?.items).toHaveLength(2);
    created.resolve(json(201, { id: '00000000-0000-4000-8000-000000007003', title: 'New', items: [] }));
    expect(await create).toEqual({ ok: true });
    expect(cached()?.items.map((checklist) => checklist.title)).toEqual(['Review', 'Delivery', 'New']);
    expect(cached(TASK)?.items).toHaveLength(3);

    const add = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_B, edit: { kind: 'add-item', text: 'y' } });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(2);
    });
    expect(cached()?.items[1]?.items).toHaveLength(1);
    added.resolve(json(201, { id: LIST_B, title: 'Delivery', items: [item(NEW_ITEM, 'x'), item('00000000-0000-4000-8000-000000007198', 'y')] }));
    expect(await add).toEqual({ ok: true });
    expect(cached()?.items[1]?.items.map((entry) => entry.text)).toEqual(['x', 'y']);

    const remove = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'delete' } });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(3);
    });
    expect(cached()?.items.map((checklist) => checklist.id)).toContain(LIST_A);
    deleted.resolve(json(200, { id: LIST_A }));
    expect(await remove).toEqual({ ok: true });
    expect(cached()?.items.map((checklist) => checklist.title)).toEqual(['Delivery', 'New']);
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['POST', path('tasks', TASK, 'checklists'), { title: 'New' }],
      ['POST', path('checklists', LIST_B, 'items'), { text: 'y' }],
      ['DELETE', path('checklists', LIST_A), undefined],
    ]);
    expect(invalidate).toHaveBeenCalledTimes(3);
  });

  it('[web-api:optimistic-checklist] failure: the queue goes on, the cache is re-read when it empties, and whoever asked gets the failure with the traceId (not-found without a traceId)', async () => {
    const { env, calls, invalidate } = setup((call) => {
      if (call.body !== undefined && JSON.stringify(call.body) === JSON.stringify({ done: true })) return apiError(403, 'forbidden');
      if (call.url.endsWith(I2)) return apiError(404, 'not_found', { resource: 'checklist_item' });
      return json(200, api1);
    });

    const failed = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'toggle-item', itemId: I1, done: true } });
    const gone = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'rename-item', itemId: I2, text: 'x' } });
    const next = applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'rename', title: 'New' } });

    expect(await failed).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(await gone).toEqual({ ok: false, reason: 'not-found' });
    expect(await next).toEqual({ ok: true });
    expect(calls).toHaveLength(3);
    expect(invalidate).toHaveBeenCalledTimes(1);
    const offline = setup(() => Promise.reject(new TypeError('network')));
    const client = createApiClient({ wait: () => Promise.resolve(), fetch: () => Promise.reject(new TypeError('network')), maxWriteAttempts: 1 });
    expect(await applyChecklist(offline.env(client), TASK, { kind: 'add', title: 'x' })).toEqual({ ok: false, reason: 'failed', traceId: null });
    expect(offline.invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:optimistic-checklist] the failure of adding an item does not change the cache and is a request failure (the container repeats the text in the notice)', async () => {
    const { env, cached, invalidate } = setup(() => apiError(403, 'forbidden'));

    const result = await applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'add-item', text: 'lost' } });

    expect(result).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(cached()).toEqual(data());
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('[web-api:optimistic-checklist] order_mismatch (somewhere else the items changed) is an outcome of its own and asks for a re-read', async () => {
    const { env, invalidate } = setup(() => apiError(422, 'validation', { issues: [{ path: ['itemIds'], code: 'order_mismatch' }] }));

    const result = await applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'reorder-items', itemIds: [I3, I1, I2] } });

    expect(result).toEqual({ ok: false, reason: 'order-mismatch' });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(isOrderMismatch(new ApiError({ kind: 'validation', status: 422, traceId: null, issues: [{ path: ['itemIds'], code: 'order_mismatch' }] }))).toBe(true);
    expect(isOrderMismatch(new ApiError({ kind: 'validation', status: 422, traceId: null, issues: [{ path: ['title'], code: 'too_big' }] }))).toBe(false);
    expect(isOrderMismatch(new ApiError({ kind: 'conflict', status: 409, traceId: null }))).toBe(false);
    expect(isOrderMismatch(new Error('x'))).toBe(false);
  });

  it('[web-api:optimistic-checklist] deleting what no longer exists (404) counts as done, for the checklist and for the item, and the checklist leaves the cache', async () => {
    const { env, cached, invalidate } = setup(() => apiError(404, 'not_found', { resource: 'checklist' }));

    const item = await applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'delete-item', itemId: I1 } });
    const checklist = await applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'delete' } });

    expect(item).toEqual({ ok: true });
    expect(checklist).toEqual({ ok: true });
    expect(cached()?.items.map((entry) => entry.id)).toEqual([LIST_B]);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('[web-api:optimistic-checklist] without the task’s checklists cached, the write just goes out and re-reads, and a failure other than 404 when deleting stays a failure', async () => {
    const { env, calls, invalidate } = setup(() => apiError(403, 'forbidden'), { cached: false });

    const result = await applyChecklist(env(), TASK, { kind: 'edit', checklistId: LIST_A, edit: { kind: 'delete' } });

    expect(result).toEqual({ ok: false, reason: 'failed', traceId: TRACE });
    expect(calls).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
