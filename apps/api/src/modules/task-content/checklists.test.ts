import {
  Checklist,
  conflict,
  DeleteChecklistResponse,
  ErrorResponse,
  forbidden,
  ListChecklistsOutput,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const TASK_CHECKLISTS = `${BASE}/tasks/${TASK.id}/checklists`;
const CHECKLIST_ID = '019a0000-0000-7000-8000-000000007001';
const ITEM_ID = '019a0000-0000-7000-8000-000000007101';
const OTHER_ITEM_ID = '019a0000-0000-7000-8000-000000007102';
const CHECKLIST_URL = `${BASE}/checklists/${CHECKLIST_ID}`;
const ITEMS_URL = `${CHECKLIST_URL}/items`;
const KEY = { 'Idempotency-Key': 'checklist-1' };

const CHECKLIST = Checklist.parse({
  id: CHECKLIST_ID,
  title: 'Review',
  items: [
    { id: ITEM_ID, text: 'first', done: true },
    { id: OTHER_ITEM_ID, text: 'second', done: false },
  ],
});
const DELETED = DeleteChecklistResponse.parse({ id: CHECKLIST_ID });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const ok = (replayed = false) => Promise.resolve({ response: CHECKLIST, replayed });
  const listChecklists = vi.fn<ApiCore['listChecklists']>(() => Promise.resolve({ taskId: TASK.id, items: [CHECKLIST] }));
  const createChecklist = vi.fn<ApiCore['createChecklist']>(() => ok());
  const renameChecklist = vi.fn<ApiCore['renameChecklist']>(() => ok());
  const deleteChecklist = vi.fn<ApiCore['deleteChecklist']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const addChecklistItem = vi.fn<ApiCore['addChecklistItem']>(() => ok());
  const updateChecklistItem = vi.fn<ApiCore['updateChecklistItem']>(() => ok());
  const deleteChecklistItem = vi.fn<ApiCore['deleteChecklistItem']>(() => ok());
  const reorderChecklistItems = vi.fn<ApiCore['reorderChecklistItems']>(() => ok());
  const mocks = { listChecklists, createChecklist, renameChecklist, deleteChecklist, addChecklistItem, updateChecklistItem, deleteChecklistItem, reorderChecklistItems };
  return { ...createTestApp({ core: { ...mocks, ...overrides } }), ...mocks };
}

function looksLikeList(value: unknown): value is ListChecklistsOutput {
  return typeof value === 'object' && value !== null;
}

function brokenList(): ListChecklistsOutput {
  const candidate: unknown = { taskId: TASK.id, items: [{ ...CHECKLIST, id: 'not-a-uuid' }] };
  if (!looksLikeList(candidate)) throw new Error('unreachable');
  return candidate;
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

const WRITES: readonly (readonly [string, string, unknown])[] = [
  ['POST', TASK_CHECKLISTS, { title: 'New' }],
  ['PATCH', CHECKLIST_URL, { title: 'New' }],
  ['DELETE', CHECKLIST_URL, undefined],
  ['POST', ITEMS_URL, { text: 'item' }],
  ['PATCH', `${ITEMS_URL}/${ITEM_ID}`, { done: true }],
  ['DELETE', `${ITEMS_URL}/${ITEM_ID}`, undefined],
  ['PUT', `${ITEMS_URL}/order`, { itemIds: [ITEM_ID] }],
];

describe('[api:checklists] the eight checklist routes', () => {
  it('[api:checklists] GET returns the checklists of the task, by id and by ref, and passes to the core what came in the route', async () => {
    const { app, listChecklists } = create();

    const byId = await app.request(...send('GET', TASK_CHECKLISTS, undefined, BEARER));
    const byRef = await app.request(...send('GET', `${BASE}/tasks/TASK-1/checklists`, undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(ListChecklistsOutput.parse(await byId.json())).toEqual({ taskId: TASK.id, items: [CHECKLIST] });
    expect(byRef.status).toBe(200);
    expect(listChecklists.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
    expect(listChecklists.mock.calls[0]?.[0]).toEqual(ctxOf(byId));
  });

  it('[api:checklists] POST of a checklist and of an item gives 201 with the checklist and, on repeat, 200 with Idempotency-Replayed; the core receives the target, the body and the key', async () => {
    const { app, createChecklist, addChecklistItem } = create();
    const replay = create({ createChecklist: () => Promise.resolve({ response: CHECKLIST, replayed: true }), addChecklistItem: () => Promise.resolve({ response: CHECKLIST, replayed: true }) });

    const created = await app.request(...send('POST', TASK_CHECKLISTS, { title: 'Review' }));
    const added = await app.request(...send('POST', ITEMS_URL, { text: 'first' }));
    const createdAgain = await replay.app.request(...send('POST', TASK_CHECKLISTS, { title: 'Review' }));
    const addedAgain = await replay.app.request(...send('POST', ITEMS_URL, { text: 'first' }));

    expect([created.status, added.status]).toEqual([201, 201]);
    expect([created, added].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null]);
    expect(Checklist.parse(await created.json())).toEqual(CHECKLIST);
    expect(createChecklist).toHaveBeenCalledWith(ctxOf(created), TASK.id, { title: 'Review' }, 'checklist-1');
    expect(addChecklistItem).toHaveBeenCalledWith(ctxOf(added), CHECKLIST_ID, { text: 'first' }, 'checklist-1');
    expect([createdAgain.status, addedAgain.status]).toEqual([200, 200]);
    expect([createdAgain, addedAgain].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true']);
  });

  it('[api:checklists] PATCH, DELETE and PUT give 200 (the checklist or the id) and, on repeat, Idempotency-Replayed: true', async () => {
    const { app, renameChecklist, deleteChecklist, updateChecklistItem, deleteChecklistItem, reorderChecklistItems } = create();
    const replay = create({
      renameChecklist: () => Promise.resolve({ response: CHECKLIST, replayed: true }),
      deleteChecklist: () => Promise.resolve({ response: DELETED, replayed: true }),
      updateChecklistItem: () => Promise.resolve({ response: CHECKLIST, replayed: true }),
      deleteChecklistItem: () => Promise.resolve({ response: CHECKLIST, replayed: true }),
      reorderChecklistItems: () => Promise.resolve({ response: CHECKLIST, replayed: true }),
    });
    const item = `${ITEMS_URL}/${ITEM_ID}`;
    const calls = (target: typeof app) =>
      Promise.all([
        target.request(...send('PATCH', CHECKLIST_URL, { title: 'New' })),
        target.request(...send('DELETE', CHECKLIST_URL)),
        target.request(...send('PATCH', item, { text: 'new', done: false })),
        target.request(...send('DELETE', item)),
        target.request(...send('PUT', `${ITEMS_URL}/order`, { itemIds: [OTHER_ITEM_ID, ITEM_ID] })),
      ]);

    const [renamed, deleted, updated, removed, reordered] = await calls(app);
    const again = await calls(replay.app);

    expect([renamed, deleted, updated, removed, reordered].map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(Checklist.parse(await renamed.json())).toEqual(CHECKLIST);
    expect(DeleteChecklistResponse.parse(await deleted.json())).toEqual({ id: CHECKLIST_ID });
    expect(Checklist.parse(await updated.json())).toEqual(CHECKLIST);
    expect([renamed, deleted, updated, removed, reordered].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null, null, null, null]);
    expect(renameChecklist).toHaveBeenCalledWith(ctxOf(renamed), CHECKLIST_ID, { title: 'New' }, 'checklist-1');
    expect(deleteChecklist).toHaveBeenCalledWith(ctxOf(deleted), CHECKLIST_ID, 'checklist-1');
    expect(updateChecklistItem).toHaveBeenCalledWith(ctxOf(updated), CHECKLIST_ID, ITEM_ID, { text: 'new', done: false }, 'checklist-1');
    expect(deleteChecklistItem).toHaveBeenCalledWith(ctxOf(removed), CHECKLIST_ID, ITEM_ID, 'checklist-1');
    expect(reorderChecklistItems).toHaveBeenCalledWith(ctxOf(reordered), CHECKLIST_ID, { itemIds: [OTHER_ITEM_ID, ITEM_ID] }, 'checklist-1');
    expect(again.map((response) => response.status)).toEqual([200, 200, 200, 200, 200]);
    expect(again.map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true', 'true', 'true', 'true']);
  });

  it('[api:checklists] the writes require the Idempotency-Key header: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const created = create();

    for (const [method, url, body] of WRITES) {
      const response = await created.app.request(...send(method, url, body, BEARER));
      expect(await issuesOf(response), `${method} ${url}`).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    }

    const mocks = [created.createChecklist, created.renameChecklist, created.deleteChecklist, created.addChecklistItem, created.updateChecklistItem, created.deleteChecklistItem, created.reorderChecklistItems];
    expect(mocks.map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('[api:checklists] an invalid body gives 422 at the field path (title, text, items, empty change) and the ids must be UUIDs', async () => {
    const { app, createChecklist, addChecklistItem, updateChecklistItem } = create();

    const emptyTitle = await issuesOf(await app.request(...send('POST', TASK_CHECKLISTS, { title: '   ' })));
    const longTitle = await issuesOf(await app.request(...send('PATCH', CHECKLIST_URL, { title: 'a'.repeat(201) })));
    const longText = await issuesOf(await app.request(...send('POST', ITEMS_URL, { text: 'a'.repeat(501) })));
    const noText = await issuesOf(await app.request(...send('POST', ITEMS_URL, {})));
    const badItems = await issuesOf(await app.request(...send('PUT', `${ITEMS_URL}/order`, { itemIds: ['x'] })));
    const badChecklist = await issuesOf(await app.request(...send('PATCH', `${BASE}/checklists/not-a-uuid`, { title: 'a' })));
    const badItem = await issuesOf(await app.request(...send('DELETE', `${ITEMS_URL}/not-a-uuid`)));
    const badTask = await issuesOf(await app.request(...send('POST', `${BASE}/tasks/TASK-1/checklists`, { title: 'a' })));
    const wrongDone = await issuesOf(await app.request(...send('PATCH', `${ITEMS_URL}/${ITEM_ID}`, { done: 'sim' })));

    expect(emptyTitle.map((issue) => issue.path.join('.'))).toEqual(['body.title']);
    expect(longTitle.map((issue) => issue.path.join('.'))).toEqual(['body.title']);
    expect(longText.map((issue) => issue.path.join('.'))).toEqual(['body.text']);
    expect(noText.map((issue) => issue.path.join('.'))).toEqual(['body.text']);
    expect(badItems.map((issue) => issue.path.join('.'))).toEqual(['body.itemIds.0']);
    expect(badChecklist).toEqual([{ path: ['path', 'checklistId'], code: 'invalid_format' }]);
    expect(badItem).toEqual([{ path: ['path', 'itemId'], code: 'invalid_format' }]);
    expect(badTask).toEqual([{ path: ['path', 'task'], code: 'invalid_format' }]);
    expect(wrongDone.map((issue) => issue.path.join('.'))).toEqual(['body.done']);
    expect([createChecklist, addChecklistItem, updateChecklistItem].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:checklists] the item PATCH with no text and no mark reaches the core, which refuses it with empty_changes (422 in body)', async () => {
    const empty = new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
    const { app, updateChecklistItem } = create({ updateChecklistItem: () => Promise.reject(empty) });

    const issues = await issuesOf(await app.request(...send('PATCH', `${ITEMS_URL}/${ITEM_ID}`, {})));

    expect(issues).toEqual([{ path: [], code: 'empty_changes' }]);
    expect(updateChecklistItem).not.toHaveBeenCalled();
  });

  it('[api:checklists] the errors of the core arrive in the format of the API: 403, 404 for task, checklist and item, 409 for idempotency, 422 for task_archived and order_mismatch', async () => {
    const archived = new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
    const mismatch = new DomainFailure(validation([{ path: ['itemIds'], code: 'order_mismatch' }]));
    const reject = (error: DomainFailure) => () => Promise.reject(error);
    const forbiddenApp = create({ createChecklist: reject(new DomainFailure(forbidden())) });
    const noTask = create({ listChecklists: reject(new DomainFailure(notFound('task'))) });
    const noChecklist = create({ renameChecklist: reject(new DomainFailure(notFound('checklist'))) });
    const noItem = create({ updateChecklistItem: reject(new DomainFailure(notFound('checklist_item'))) });
    const clash = create({ addChecklistItem: reject(new DomainFailure(conflict('idempotency'))) });
    const archivedApp = create({ deleteChecklist: reject(archived) });
    const mismatchApp = create({ reorderChecklistItems: reject(mismatch) });

    const byAgent = await forbiddenApp.app.request(...send('POST', TASK_CHECKLISTS, { title: 'a' }));
    const task404 = await noTask.app.request(...send('GET', TASK_CHECKLISTS, undefined, BEARER));
    const checklist404 = await noChecklist.app.request(...send('PATCH', CHECKLIST_URL, { title: 'a' }));
    const item404 = await noItem.app.request(...send('PATCH', `${ITEMS_URL}/${ITEM_ID}`, { done: true }));
    const idempotency = await clash.app.request(...send('POST', ITEMS_URL, { text: 'a' }));
    const archivedTask = await archivedApp.app.request(...send('DELETE', CHECKLIST_URL));
    const wrongOrder = await mismatchApp.app.request(...send('PUT', `${ITEMS_URL}/order`, { itemIds: [ITEM_ID] }));

    expect(byAgent.status).toBe(403);
    expect([task404.status, checklist404.status, item404.status]).toEqual([404, 404, 404]);
    expect(ErrorResponse.parse(await task404.json()).error.details).toEqual({ resource: 'task' });
    expect(ErrorResponse.parse(await checklist404.json()).error.details).toEqual({ resource: 'checklist' });
    expect(ErrorResponse.parse(await item404.json()).error.details).toEqual({ resource: 'checklist_item' });
    expect(idempotency.status).toBe(409);
    expect(await issuesOf(archivedTask)).toEqual([{ path: ['taskId'], code: 'task_archived' }]);
    expect(await issuesOf(wrongOrder)).toEqual([{ path: ['itemIds'], code: 'order_mismatch' }]);
  });

  it('[api:checklists] without a session all eight routes give 401, and a response outside the contract of the core becomes an error, it does not leak to the screen', async () => {
    const { app } = create();
    const broken = create({ listChecklists: () => Promise.resolve(brokenList()) });
    const urls: [string, string][] = [['GET', TASK_CHECKLISTS], ...WRITES.map(([method, url]): [string, string] => [method, url])];

    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    expect(urls).toHaveLength(8);
    expect((await broken.app.request(...send('GET', TASK_CHECKLISTS, undefined, BEARER))).status).toBe(500);
  });
});
