import {
  Comment,
  DeleteCommentResponse,
  ErrorResponse,
  forbidden,
  ListCommentsOutput,
  notFound,
  validation,
  conflict,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const COMMENTS = `${BASE}/tasks/${TASK.id}/comments`;
const COMMENT_ID = '019a0000-0000-7000-8000-000000006001';
const KEY = { 'Idempotency-Key': 'comment-1' };
const DELETED = DeleteCommentResponse.parse({ id: COMMENT_ID });

const COMMENT = Comment.parse({
  id: COMMENT_ID,
  taskId: TASK.id,
  author: { id: ACTOR_ID, kind: 'user', name: 'Dev' },
  session: null,
  bodyMd: 'Text **in** Markdown',
  createdAt: '2026-11-06T12:00:00.000Z',
  editedAt: null,
});

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const getTask = vi.fn<ApiCore['getTask']>(() => Promise.resolve(TASK));
  const listComments = vi.fn<ApiCore['listComments']>(() => Promise.resolve({ items: [COMMENT], nextCursor: null }));
  const addComment = vi.fn<ApiCore['addComment']>(() => Promise.resolve({ response: COMMENT, replayed: false }));
  const editComment = vi.fn<ApiCore['editComment']>(() => Promise.resolve({ response: COMMENT, replayed: false }));
  const deleteComment = vi.fn<ApiCore['deleteComment']>(() => Promise.resolve({ response: DELETED, replayed: false }));
  const core = { getTask, listComments, addComment, editComment, deleteComment, ...overrides };
  return { ...createTestApp({ core }), getTask, listComments, addComment, editComment, deleteComment };
}

function looksLikePage(value: unknown): value is ListCommentsOutput {
  return typeof value === 'object' && value !== null;
}

function brokenPage(): ListCommentsOutput {
  const candidate: unknown = { items: [{ ...COMMENT, id: 'not-a-uuid' }], nextCursor: null };
  if (!looksLikePage(candidate)) throw new Error('unreachable');
  return candidate;
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:comments] the four comment routes', () => {
  it('[api:comments] GET returns the page, accepts the id and the ref of the task and passes the task from the route to the core as it came, along with the cursor and the limit', async () => {
    const { app, listComments, getTask } = create();

    const byId = await app.request(...send('GET', COMMENTS, undefined, BEARER));
    const byRef = await app.request(...send('GET', `${BASE}/tasks/TASK-1/comments?cursor=abc_-1&limit=25`, undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(ListCommentsOutput.parse(await byId.json())).toEqual({ items: [COMMENT], nextCursor: null });
    expect(getTask).not.toHaveBeenCalled();
    expect(listComments.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [TASK.id, {}],
      ['TASK-1', { cursor: 'abc_-1', limit: 25 }],
    ]);
    expect(listComments.mock.calls[0]?.[0]).toEqual(ctxOf(byId));
    expect(byRef.status).toBe(200);
  });

  it('[api:comments] GET with a limit out of range or an empty cursor gives 422 on the query, without calling the core', async () => {
    const { app, listComments } = create();

    const zero = await issuesOf(await app.request(...send('GET', `${COMMENTS}?limit=0`, undefined, BEARER)));
    const big = await issuesOf(await app.request(...send('GET', `${COMMENTS}?limit=101`, undefined, BEARER)));
    const cursor = await issuesOf(await app.request(...send('GET', `${COMMENTS}?cursor=`, undefined, BEARER)));

    expect([zero, big, cursor].map((issues) => issues.map((issue) => issue.path))).toEqual([[['query', 'limit']], [['query', 'limit']], [['query', 'cursor']]]);
    expect(listComments).not.toHaveBeenCalled();
  });

  it('[api:comments] POST returns 201 with the comment and passes to the core the task of the route, the text as it came and the key; the repeat gives 200 with Idempotency-Replayed', async () => {
    const { app, addComment, getTask } = create();
    const replay = create({ addComment: () => Promise.resolve({ response: COMMENT, replayed: true }) });
    const body = { bodyMd: '  text with spaces  \n' };

    const response = await app.request(...send('POST', `${BASE}/tasks/TASK-1/comments`, body));
    const replayed = await replay.app.request(...send('POST', COMMENTS, body));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(Comment.parse(await response.json())).toEqual(COMMENT);
    expect(addComment).toHaveBeenCalledWith(ctxOf(response), 'TASK-1', body, 'comment-1');
    expect(getTask).not.toHaveBeenCalled();
    expect(replayed.status).toBe(200);
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
    expect(Comment.parse(await replayed.json())).toEqual(COMMENT);
  });

  it('[api:comments] PATCH and DELETE return 200 (the comment and the id) and, on repeat, Idempotency-Replayed: true', async () => {
    const { app, editComment, deleteComment } = create();
    const replay = create({
      editComment: () => Promise.resolve({ response: COMMENT, replayed: true }),
      deleteComment: () => Promise.resolve({ response: DELETED, replayed: true }),
    });
    const url = `${COMMENTS}/${COMMENT_ID}`;

    const edited = await app.request(...send('PATCH', url, { bodyMd: 'new' }));
    const deleted = await app.request(...send('DELETE', url));
    const editedAgain = await replay.app.request(...send('PATCH', url, { bodyMd: 'new' }));
    const deletedAgain = await replay.app.request(...send('DELETE', url));

    expect(edited.status).toBe(200);
    expect(Comment.parse(await edited.json())).toEqual(COMMENT);
    expect(DeleteCommentResponse.parse(await deleted.json())).toEqual({ id: COMMENT_ID });
    expect([edited, deleted].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual([null, null]);
    expect(editComment).toHaveBeenCalledWith(ctxOf(edited), TASK.id, COMMENT_ID, { bodyMd: 'new' }, 'comment-1');
    expect(deleteComment).toHaveBeenCalledWith(ctxOf(deleted), TASK.id, COMMENT_ID, 'comment-1');
    expect([editedAgain, deletedAgain].map((response) => response.headers.get('Idempotency-Replayed'))).toEqual(['true', 'true']);
  });

  it('[api:comments] the writes require the Idempotency-Key header: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const { app, addComment, editComment, deleteComment } = create();
    const url = `${COMMENTS}/${COMMENT_ID}`;

    const responses = [
      await app.request(...send('POST', COMMENTS, { bodyMd: 'a' }, BEARER)),
      await app.request(...send('PATCH', url, { bodyMd: 'a' }, BEARER)),
      await app.request(...send('DELETE', url, undefined, BEARER)),
    ];

    for (const response of responses) expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect([addComment, editComment, deleteComment].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('[api:comments] an invalid body gives 422 on body.bodyMd (empty, only spaces, above the limit, missing) and the comment id must be a UUID', async () => {
    const { app, addComment, editComment } = create();

    const empty = await issuesOf(await app.request(...send('POST', COMMENTS, { bodyMd: '' })));
    const blank = await issuesOf(await app.request(...send('POST', COMMENTS, { bodyMd: ' \n\t ' })));
    const long = await issuesOf(await app.request(...send('PATCH', `${COMMENTS}/${COMMENT_ID}`, { bodyMd: 'a'.repeat(50_001) })));
    const missing = await issuesOf(await app.request(...send('POST', COMMENTS, {})));
    const badId = await issuesOf(await app.request(...send('PATCH', `${COMMENTS}/not-a-uuid`, { bodyMd: 'a' })));
    const badDelete = await issuesOf(await app.request(...send('DELETE', `${COMMENTS}/not-a-uuid`)));

    for (const issues of [empty, blank, long, missing]) {
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.every((issue) => issue.path.join('.') === 'body.bodyMd')).toBe(true);
    }
    expect(badId).toEqual([{ path: ['path', 'commentId'], code: 'invalid_format' }]);
    expect(badDelete).toEqual([{ path: ['path', 'commentId'], code: 'invalid_format' }]);
    expect([addComment, editComment].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  });

  it('[api:comments] the errors of the core arrive in the format of the API: 403 for an agent or a non-author, 404 for the task and the comment, 409 for idempotency, 422 for an archived task', async () => {
    const archived = new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
    const forbiddenApp = create({ addComment: () => Promise.reject(new DomainFailure(forbidden())), editComment: () => Promise.reject(new DomainFailure(forbidden())) });
    const missingComment = create({ deleteComment: () => Promise.reject(new DomainFailure(notFound('comment'))) });
    const missingTask = create({ listComments: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const conflicting = create({ addComment: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });
    const archivedApp = create({ addComment: () => Promise.reject(archived) });

    const byAgent = await forbiddenApp.app.request(...send('POST', COMMENTS, { bodyMd: 'a' }));
    const notAuthor = await forbiddenApp.app.request(...send('PATCH', `${COMMENTS}/${COMMENT_ID}`, { bodyMd: 'a' }));
    const gone = await missingComment.app.request(...send('DELETE', `${COMMENTS}/${COMMENT_ID}`));
    const noTask = await missingTask.app.request(...send('GET', COMMENTS, undefined, BEARER));
    const clash = await conflicting.app.request(...send('POST', COMMENTS, { bodyMd: 'a' }));
    const archivedTask = await archivedApp.app.request(...send('POST', COMMENTS, { bodyMd: 'a' }));

    expect([byAgent.status, notAuthor.status]).toEqual([403, 403]);
    expect(ErrorResponse.parse(await gone.json()).error.details).toEqual({ resource: 'comment' });
    expect(gone.status).toBe(404);
    expect(noTask.status).toBe(404);
    expect(ErrorResponse.parse(await noTask.json()).error.details).toEqual({ resource: 'task' });
    expect(clash.status).toBe(409);
    expect(await issuesOf(archivedTask)).toEqual([{ path: ['taskId'], code: 'task_archived' }]);
    expect(missingTask.getTask).not.toHaveBeenCalled();
  });

  it('[api:comments] without a session all four routes give 401, and a response outside the contract of the core becomes an error, it does not leak to the screen', async () => {
    const { app } = create();
    const broken = create({ listComments: () => Promise.resolve(brokenPage()) });
    const urls: [string, string][] = [
      ['GET', COMMENTS],
      ['POST', COMMENTS],
      ['PATCH', `${COMMENTS}/${COMMENT_ID}`],
      ['DELETE', `${COMMENTS}/${COMMENT_ID}`],
    ];

    for (const [method, url] of urls) expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    expect((await broken.app.request(...send('GET', COMMENTS, undefined, BEARER))).status).toBe(500);
  });
});
