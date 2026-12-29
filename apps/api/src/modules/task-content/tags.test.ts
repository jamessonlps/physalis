import {
  DeleteTagResponse,
  ErrorResponse,
  forbidden,
  ListTagsOutput,
  notFound,
  SetTaskTagsResponse,
  Tag,
  TaskTagsOutput,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const TAG_ID = '019a0000-0000-7000-8000-000000004001';
const OTHER_TAG_ID = '019a0000-0000-7000-8000-000000004002';
const KEY = { 'Idempotency-Key': 'tag-1' };

const TAG = Tag.parse({ id: TAG_ID, name: 'backend', color: 'blue' });
const DELETED = DeleteTagResponse.parse({ id: TAG_ID });
const SET = SetTaskTagsResponse.parse({ id: TASK.id, ref: TASK.ref, tagIds: [TAG_ID, OTHER_TAG_ID] });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listTags = vi.fn<ApiCore['listTags']>(() => Promise.resolve({ items: [{ ...TAG, taskCount: 3 }] }));
  const createTag = vi.fn<ApiCore['createTag']>(() => Promise.resolve({ response: TAG, replayed: false }));
  const updateTag = vi.fn<ApiCore['updateTag']>(() => Promise.resolve({ response: TAG, replayed: false }));
  const deleteTag = vi.fn<ApiCore['deleteTag']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const listTaskTags = vi.fn<ApiCore['listTaskTags']>(() => Promise.resolve({ items: [TAG] }));
  const setTaskTags = vi.fn<ApiCore['setTaskTags']>(() => Promise.resolve({ response: SET, replayed: false }));
  const core = { listTags, createTag, updateTag, deleteTag, listTaskTags, setTaskTags, ...overrides };
  return { ...createTestApp({ core }), listTags, createTag, updateTag, deleteTag, listTaskTags, setTaskTags };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

function looksLikeUsage(value: unknown): value is ListTagsOutput {
  return typeof value === 'object' && value !== null;
}

function brokenUsage(): ListTagsOutput {
  const candidate: unknown = { items: [{ id: 'not-a-uuid', name: 'a', color: 'blue', taskCount: 1 }] };
  if (!looksLikeUsage(candidate)) throw new Error('unreachable');
  return candidate;
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:tags] the six tag routes', () => {
  it('[api:tags] GET /tags returns the tags with their usage, for the person in the session', async () => {
    const { app, listTags } = create();

    const response = await app.request(...send('GET', `${BASE}/tags`, undefined, BEARER));

    expect(response.status).toBe(200);
    expect(ListTagsOutput.parse(await response.json()).items).toEqual([{ ...TAG, taskCount: 3 }]);
    expect(listTags).toHaveBeenCalledWith(ctxOf(response));
  });

  it('[api:tags] POST /tags returns 201 with the tag and passes the trimmed name, the color and the key to the core', async () => {
    const { app, createTag } = create();

    const response = await app.request(...send('POST', `${BASE}/tags`, { name: '  backend ', color: 'blue' }));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(Tag.parse(await response.json())).toEqual(TAG);
    expect(createTag).toHaveBeenCalledWith(ctxOf(response), { name: 'backend', color: 'blue' }, 'tag-1');
  });

  it('[api:tags] the repeat of the POST returns 200 with Idempotency-Replayed: true and the same tag', async () => {
    const { app } = create({ createTag: () => Promise.resolve({ response: TAG, replayed: true }) });

    const response = await app.request(...send('POST', `${BASE}/tags`, { name: 'backend', color: 'blue' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Tag.parse(await response.json())).toEqual(TAG);
  });

  it('[api:tags] PATCH /tags/{tagId} returns 200 with the tag, and on repeat with Idempotency-Replayed: true', async () => {
    const { app, updateTag } = create();
    const replay = create({ updateTag: () => Promise.resolve({ response: TAG, replayed: true }) });

    const response = await app.request(...send('PATCH', `${BASE}/tags/${TAG_ID}`, { color: 'red' }));
    const replayed = await replay.app.request(...send('PATCH', `${BASE}/tags/${TAG_ID}`, { name: 'new' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(updateTag).toHaveBeenCalledWith(ctxOf(response), TAG_ID, { color: 'red' }, 'tag-1');
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:tags] DELETE /tags/{tagId} returns 200 with the id, and on repeat with Idempotency-Replayed: true', async () => {
    const { app, deleteTag } = create();
    const replay = create({ deleteTag: () => Promise.resolve({ response: DELETED, replayed: true }) });

    const response = await app.request(...send('DELETE', `${BASE}/tags/${TAG_ID}`));
    const replayed = await replay.app.request(...send('DELETE', `${BASE}/tags/${TAG_ID}`));

    expect(response.status).toBe(200);
    expect(DeleteTagResponse.parse(await response.json())).toEqual({ id: TAG_ID });
    expect(deleteTag).toHaveBeenCalledWith(ctxOf(response), TAG_ID, 'tag-1');
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:tags] GET /tasks/{task}/tags accepts the id and the ref and returns the tags in order', async () => {
    const { app, listTaskTags } = create();

    const byId = await app.request(...send('GET', `${BASE}/tasks/${TASK.id}/tags`, undefined, BEARER));
    const byRef = await app.request(...send('GET', `${BASE}/tasks/TASK-1/tags`, undefined, BEARER));

    expect(TaskTagsOutput.parse(await byId.json()).items).toEqual([TAG]);
    expect(byRef.status).toBe(200);
    expect(listTaskTags.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
  });

  it('[api:tags] PUT /tasks/{task}/tags passes the set to the core, returns the set and signals the repeat', async () => {
    const { app, setTaskTags } = create();
    const replay = create({ setTaskTags: () => Promise.resolve({ response: SET, replayed: true }) });
    const body = { tagIds: [TAG_ID, OTHER_TAG_ID] };

    const response = await app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, body));
    const replayed = await replay.app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, body));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(SetTaskTagsResponse.parse(await response.json())).toEqual(SET);
    expect(setTaskTags).toHaveBeenCalledWith(ctxOf(response), TASK.id, body, 'tag-1');
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:tags] the writes require the Idempotency-Key header: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const { app, createTag, updateTag, deleteTag, setTaskTags } = create();

    const responses = [
      await app.request(...send('POST', `${BASE}/tags`, { name: 'a', color: 'blue' }, BEARER)),
      await app.request(...send('PATCH', `${BASE}/tags/${TAG_ID}`, { name: 'a' }, BEARER)),
      await app.request(...send('DELETE', `${BASE}/tags/${TAG_ID}`, undefined, BEARER)),
      await app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, { tagIds: [] }, BEARER)),
    ];

    for (const response of responses) expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect([createTag, updateTag, deleteTag, setTaskTags].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it('[api:tags] an invalid body gives 422 at the field path: empty or too long name, color outside the palette, set of more than 50 or with an invalid id', async () => {
    const { app, createTag, setTaskTags } = create();

    const blank = await issuesOf(await app.request(...send('POST', `${BASE}/tags`, { name: '   ', color: 'blue' })));
    const long = await issuesOf(await app.request(...send('POST', `${BASE}/tags`, { name: 'a'.repeat(41), color: 'blue' })));
    const color = await issuesOf(await app.request(...send('POST', `${BASE}/tags`, { name: 'a', color: '#fff' })));
    const many = await issuesOf(await app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, { tagIds: Array.from({ length: 51 }, () => TAG_ID) })));
    const badId = await issuesOf(await app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, { tagIds: ['x'] })));

    expect(blank).toEqual([{ path: ['body', 'name'], code: 'too_small' }]);
    expect(long).toEqual([{ path: ['body', 'name'], code: 'too_big' }]);
    expect(color.map((issue) => issue.path)).toEqual([['body', 'color']]);
    expect(many.map((issue) => issue.path)).toEqual([['body', 'tagIds']]);
    expect(badId.map((issue) => issue.path)).toEqual([['body', 'tagIds', '0']]);
    expect([createTag, setTaskTags].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:tags] the PUT only accepts the task id (the ref gives 422 on path.task) and the tag id must be a UUID', async () => {
    const { app } = create();

    const byRef = await issuesOf(await app.request(...send('PUT', `${BASE}/tasks/TASK-1/tags`, { tagIds: [] })));
    const badTag = await issuesOf(await app.request(...send('PATCH', `${BASE}/tags/not-a-uuid`, { name: 'a' })));
    const badDelete = await issuesOf(await app.request(...send('DELETE', `${BASE}/tags/not-a-uuid`)));

    expect(byRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(badTag).toEqual([{ path: ['path', 'tagId'], code: 'invalid_format' }]);
    expect(badDelete).toEqual([{ path: ['path', 'tagId'], code: 'invalid_format' }]);
  });

  it('[api:tags] the errors of the core arrive in the format of the API: name_taken and unknown_tag in 422, the tag that does not exist in 404 for tag, agent in 403', async () => {
    const taken = new DomainFailure(validation([{ path: ['name'], code: 'name_taken' }]));
    const unknown = new DomainFailure(validation([{ path: ['tagIds', 1], code: 'unknown_tag' }]));
    const archived = new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
    const empty = new DomainFailure(validation([{ path: [], code: 'empty_changes' }]));
    const { app } = create({
      createTag: () => Promise.reject(taken),
      setTaskTags: () => Promise.reject(unknown),
      updateTag: () => Promise.reject(empty),
      deleteTag: () => Promise.reject(new DomainFailure(notFound('tag'))),
    });
    const forbiddenApp = create({ createTag: () => Promise.reject(new DomainFailure(forbidden())) });
    const archivedApp = create({ setTaskTags: () => Promise.reject(archived) });

    const duplicated = await app.request(...send('POST', `${BASE}/tags`, { name: 'backend', color: 'blue' }));
    const unknownTag = await app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, { tagIds: [TAG_ID] }));
    const emptyPatch = await app.request(...send('PATCH', `${BASE}/tags/${TAG_ID}`, {}));
    const missing = await app.request(...send('DELETE', `${BASE}/tags/${TAG_ID}`));
    const byAgent = await forbiddenApp.app.request(...send('POST', `${BASE}/tags`, { name: 'a', color: 'blue' }));
    const archivedTask = await archivedApp.app.request(...send('PUT', `${BASE}/tasks/${TASK.id}/tags`, { tagIds: [] }));

    expect(await issuesOf(duplicated)).toEqual([{ path: ['name'], code: 'name_taken' }]);
    expect(await issuesOf(unknownTag)).toEqual([{ path: ['tagIds', 1], code: 'unknown_tag' }]);
    expect(await issuesOf(emptyPatch)).toEqual([{ path: [], code: 'empty_changes' }]);
    expect(await issuesOf(archivedTask)).toEqual([{ path: ['taskId'], code: 'task_archived' }]);
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'tag' });
    expect(byAgent.status).toBe(403);
  });

  it('[api:tags] without a session all six routes give 401, and a response outside the contract of the core becomes an error, it does not leak to the screen', async () => {
    const { app } = create();
    const broken = create({ listTags: () => Promise.resolve(brokenUsage()) });

    const urls: [string, string][] = [
      ['GET', `${BASE}/tags`],
      ['POST', `${BASE}/tags`],
      ['PATCH', `${BASE}/tags/${TAG_ID}`],
      ['DELETE', `${BASE}/tags/${TAG_ID}`],
      ['GET', `${BASE}/tasks/${TASK.id}/tags`],
      ['PUT', `${BASE}/tasks/${TASK.id}/tags`],
    ];
    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    expect((await broken.app.request(...send('GET', `${BASE}/tags`, undefined, BEARER))).status).toBe(500);
  });
});
