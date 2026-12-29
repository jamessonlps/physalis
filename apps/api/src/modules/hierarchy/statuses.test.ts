import {
  conflict,
  DeleteStatusResponse,
  ErrorResponse,
  forbidden,
  ListStatus,
  ListStatusesOutput,
  notFound,
  ReplaceStatusesResponse,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const LIST_ID = '019a0000-0000-7000-8000-000000005001';
const OTHER_LIST_ID = '019a0000-0000-7000-8000-000000005002';
const STATUS_ID = '019a0000-0000-7000-8000-000000005101';
const TARGET_ID = '019a0000-0000-7000-8000-000000005102';
const BASE = `/workspaces/${WORKSPACE_ID}/lists/${LIST_ID}/statuses`;
const KEY = { 'Idempotency-Key': 'status-1' };

const STATUS = ListStatus.parse({ id: STATUS_ID, name: 'Script', color: 'purple', group: 'active', isDefault: true });
const DELETED = DeleteStatusResponse.parse({ id: STATUS_ID, movedCount: 12 });
const REPLACED = ReplaceStatusesResponse.parse({ items: [STATUS], movedCount: 3 });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listStatuses = vi.fn<ApiCore['listStatuses']>(() => Promise.resolve({ items: [{ ...STATUS, taskCount: 4, archivedCount: 1 }] }));
  const createStatus = vi.fn<ApiCore['createStatus']>(() => Promise.resolve({ response: STATUS, replayed: false }));
  const updateStatus = vi.fn<ApiCore['updateStatus']>(() => Promise.resolve({ response: STATUS, replayed: false }));
  const reorderStatus = vi.fn<ApiCore['reorderStatus']>(() => Promise.resolve({ response: STATUS, replayed: false }));
  const deleteStatus = vi.fn<ApiCore['deleteStatus']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const replaceStatuses = vi.fn<ApiCore['replaceStatuses']>(() => Promise.resolve({ response: REPLACED, replayed: false }));
  const core = { listStatuses, createStatus, updateStatus, reorderStatus, deleteStatus, replaceStatuses, ...overrides };
  return { ...createTestApp({ core }), listStatuses, createStatus, updateStatus, reorderStatus, deleteStatus, replaceStatuses };
}

function replayed<Response>(response: Response) {
  return () => Promise.resolve({ response, replayed: true });
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

const WRITES: readonly (readonly [string, string, unknown])[] = [
  ['POST', BASE, { name: 'Script', color: 'purple', group: 'active' }],
  ['PATCH', `${BASE}/${STATUS_ID}`, { name: 'Recording' }],
  ['POST', `${BASE}/${STATUS_ID}/reorder`, { beforeStatusId: null, afterStatusId: TARGET_ID }],
  ['DELETE', `${BASE}/${STATUS_ID}?targetStatusId=${TARGET_ID}`, undefined],
  ['PUT', BASE, { source: { kind: 'template', templateId: 'video' } }],
];

describe('[api:status-routes] the six list status routes', () => {
  it('[api:status-routes] GET returns the statuses with their usage, for the session’s person and the list in the path', async () => {
    const { app, listStatuses } = create();

    const response = await app.request(...send('GET', BASE, undefined, BEARER));

    expect(response.status).toBe(200);
    expect(ListStatusesOutput.parse(await response.json()).items).toEqual([{ ...STATUS, taskCount: 4, archivedCount: 1 }]);
    expect(listStatuses).toHaveBeenCalledWith(ctxOf(response), LIST_ID);
  });

  it('[api:status-routes] POST returns 201 with the status (trimmed name) and, on repetition, 200 with Idempotency-Replayed', async () => {
    const { app, createStatus } = create();
    const replay = create({ createStatus: replayed(STATUS) });

    const response = await app.request(...send('POST', BASE, { name: '  Script ', color: 'purple', group: 'active' }));
    const again = await replay.app.request(...send('POST', BASE, { name: 'Script', color: 'purple', group: 'active' }));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(ListStatus.parse(await response.json())).toEqual(STATUS);
    expect(createStatus).toHaveBeenCalledWith(ctxOf(response), LIST_ID, { name: 'Script', color: 'purple', group: 'active' }, 'status-1');
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:status-routes] PATCH, reorder, DELETE with a target, and PUT pass the list, the status, the body or the query, and the key to the core', async () => {
    const { app, updateStatus, reorderStatus, deleteStatus, replaceStatuses } = create();

    const patched = await app.request(...send('PATCH', `${BASE}/${STATUS_ID}`, { group: 'closed' }));
    const reordered = await app.request(...send('POST', `${BASE}/${STATUS_ID}/reorder`, { beforeStatusId: TARGET_ID, afterStatusId: null }));
    const deleted = await app.request(...send('DELETE', `${BASE}/${STATUS_ID}?targetStatusId=${TARGET_ID}`));
    const withoutTarget = await app.request(...send('DELETE', `${BASE}/${STATUS_ID}`));
    const replaced = await app.request(...send('PUT', BASE, { source: { kind: 'list', listId: OTHER_LIST_ID } }));

    expect([patched.status, reordered.status, deleted.status, withoutTarget.status, replaced.status]).toEqual([200, 200, 200, 200, 200]);
    expect(updateStatus).toHaveBeenCalledWith(ctxOf(patched), LIST_ID, STATUS_ID, { group: 'closed' }, 'status-1');
    expect(reorderStatus).toHaveBeenCalledWith(ctxOf(reordered), LIST_ID, STATUS_ID, { beforeStatusId: TARGET_ID, afterStatusId: null }, 'status-1');
    expect(deleteStatus).toHaveBeenCalledWith(ctxOf(deleted), LIST_ID, STATUS_ID, { targetStatusId: TARGET_ID }, 'status-1');
    expect(deleteStatus).toHaveBeenCalledWith(ctxOf(withoutTarget), LIST_ID, STATUS_ID, {}, 'status-1');
    expect(replaceStatuses).toHaveBeenCalledWith(ctxOf(replaced), LIST_ID, { source: { kind: 'list', listId: OTHER_LIST_ID } }, 'status-1');
    expect(DeleteStatusResponse.parse(await deleted.json())).toEqual(DELETED);
    expect(ReplaceStatusesResponse.parse(await replaced.json())).toEqual(REPLACED);
  });

  it('[api:status-routes] the repeat of the PATCH, of the reorder, of the DELETE and of the PUT flags Idempotency-Replayed', async () => {
    const { app } = create({
      updateStatus: replayed(STATUS),
      reorderStatus: replayed(STATUS),
      deleteStatus: replayed(DELETED),
      replaceStatuses: replayed(REPLACED),
    });

    for (const [method, url, body] of WRITES.slice(1)) {
      const response = await app.request(...send(method, url, body));
      expect(response.status, `${method} ${url}`).toBe(200);
      expect(response.headers.get('Idempotency-Replayed'), `${method} ${url}`).toBe('true');
    }
  });

  it('[api:status-routes] the writes require Idempotency-Key, and an invalid body or id returns 422 at the field path without calling the core', async () => {
    const mocks = create();

    for (const [method, url, body] of WRITES) {
      expect(await issuesOf(await mocks.app.request(...send(method, url, body, BEARER))), `${method} ${url}`).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    }
    const hex = await issuesOf(await mocks.app.request(...send('POST', BASE, { name: 'a', color: '#94a3b8', group: 'active' })));
    const long = await issuesOf(await mocks.app.request(...send('POST', BASE, { name: 'a'.repeat(51), color: 'gray', group: 'active' })));
    const badStatus = await issuesOf(await mocks.app.request(...send('PATCH', `${BASE}/not-a-uuid`, { name: 'a' })));
    const badTarget = await issuesOf(await mocks.app.request(...send('DELETE', `${BASE}/${STATUS_ID}?targetStatusId=x`)));
    const badSource = await issuesOf(await mocks.app.request(...send('PUT', BASE, { source: { kind: 'space' } })));
    const badNeighbor = await issuesOf(await mocks.app.request(...send('POST', `${BASE}/${STATUS_ID}/reorder`, { beforeStatusId: 'x', afterStatusId: null })));

    expect(hex.map((issue) => issue.path)).toEqual([['body', 'color']]);
    expect(long).toEqual([{ path: ['body', 'name'], code: 'too_big' }]);
    expect(badStatus).toEqual([{ path: ['path', 'statusId'], code: 'invalid_format' }]);
    expect(badTarget).toEqual([{ path: ['query', 'targetStatusId'], code: 'invalid_format' }]);
    expect(badSource.map((issue) => issue.path)).toEqual([['body', 'source', 'kind']]);
    expect(badNeighbor).toEqual([{ path: ['body', 'beforeStatusId'], code: 'invalid_format' }]);
    const calls = [mocks.createStatus, mocks.updateStatus, mocks.reorderStatus, mocks.deleteStatus, mocks.replaceStatuses].map((mock) => mock.mock.calls.length);
    expect(calls).toEqual([0, 0, 0, 0, 0]);
  });

  it('[api:status-routes] the core’s errors arrive in the API format: validations as 422, the order conflict as 409, and a list or status that does not exist as 404', async () => {
    const fail = (path: (string | number)[], code: string) => () => Promise.reject(new DomainFailure(validation([{ path, code }])));
    const { app } = create({
      createStatus: fail(['name'], 'name_taken'),
      updateStatus: fail(['group'], 'last_in_group'),
      reorderStatus: () => Promise.reject(new DomainFailure(conflict('order'))),
      deleteStatus: fail(['targetStatusId'], 'destination_required'),
      replaceStatuses: fail(['source'], 'status_mapping'),
    });
    const missing = create({ listStatuses: () => Promise.reject(new DomainFailure(notFound('list'))), deleteStatus: () => Promise.reject(new DomainFailure(notFound('status'))) });

    const answer = async (index: number) => {
      const [method, url, body] = WRITES[index] ?? ['GET', BASE, undefined];
      return app.request(...send(method, url, body));
    };
    const [created, updated, reordered, deleted, replaced] = [await answer(0), await answer(1), await answer(2), await answer(3), await answer(4)];
    expect(await issuesOf(created)).toEqual([{ path: ['name'], code: 'name_taken' }]);
    expect(await issuesOf(updated)).toEqual([{ path: ['group'], code: 'last_in_group' }]);
    expect(reordered.status).toBe(409);
    expect(ErrorResponse.parse(await reordered.json()).error.details).toEqual({ reason: 'order' });
    expect(await issuesOf(deleted)).toEqual([{ path: ['targetStatusId'], code: 'destination_required' }]);
    expect(await issuesOf(replaced)).toEqual([{ path: ['source'], code: 'status_mapping' }]);
    const noList = await missing.app.request(...send('GET', BASE, undefined, BEARER));
    const noStatus = await missing.app.request(...send('DELETE', `${BASE}/${STATUS_ID}`));
    expect([noList.status, noStatus.status]).toEqual([404, 404]);
    expect(ErrorResponse.parse(await noList.json()).error.details).toEqual({ resource: 'list' });
    expect(ErrorResponse.parse(await noStatus.json()).error.details).toEqual({ resource: 'status' });
  });

  it('[api:status-routes] without a session the six routes return 401', async () => {
    const { app } = create();
    for (const [method, url] of [['GET', BASE] as const, ...WRITES]) {
      expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    }
  });
});

describe('[api:status-agent-403] only the person writes statuses', () => {
  it('[api:status-agent-403] the core’s refusal of an agent becomes 403 forbidden on each of the five writes', async () => {
    const refuse = () => Promise.reject(new DomainFailure(forbidden()));
    const { app } = create({ createStatus: refuse, updateStatus: refuse, reorderStatus: refuse, deleteStatus: refuse, replaceStatuses: refuse });

    for (const [method, url, body] of WRITES) {
      const response = await app.request(...send(method, url, body));
      expect(response.status, `${method} ${url}`).toBe(403);
      expect(ErrorResponse.parse(await response.json()).error.code).toBe('forbidden');
    }
  });
});
