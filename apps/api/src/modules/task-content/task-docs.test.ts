import {
  CreateTaskDocLinkResponse,
  DeleteTaskLinkResponse,
  ErrorResponse,
  forbidden,
  ItemReferencesOutput,
  notFound,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const DOC_ID = '019a0000-0000-7000-8000-000000007001';
const LINK_ID = '019a0000-0000-7000-8000-000000007002';
const SPACE_ID = '019a0000-0000-7000-8000-000000007003';
const KEY = { 'Idempotency-Key': 'link-doc-1' };

const DOC = { kind: 'doc', id: DOC_ID, ref: 'DOC-4', title: 'Plan', location: { kind: 'space', id: SPACE_ID } };
const LINK = CreateTaskDocLinkResponse.parse({ id: LINK_ID, taskId: TASK.id, doc: DOC });
const DOCS = ItemReferencesOutput.parse({ itemId: TASK.id, items: [{ item: DOC, origins: ['linked', 'mentions'], linkId: LINK_ID }], total: 1, nextCursor: 'next' });
const REMOVED = DeleteTaskLinkResponse.parse({ id: LINK_ID });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listTaskDocs = vi.fn<ApiCore['listTaskDocs']>(() => Promise.resolve(DOCS));
  const createTaskDocLink = vi.fn<ApiCore['createTaskDocLink']>(() => Promise.resolve({ response: LINK, replayed: false }));
  const deleteTaskDocLink = vi.fn<ApiCore['deleteTaskDocLink']>(() => Promise.resolve({ response: REMOVED, replayed: false }));
  return { ...createTestApp({ core: { listTaskDocs, createTaskDocLink, deleteTaskDocLink, ...overrides } }), listTaskDocs, createTaskDocLink, deleteTaskDocLink };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
const DOCS_URL = (task: string = TASK.id) => `${BASE}/tasks/${task}/docs`;

describe('[api:task-docs-routes] the routes of the docs of a task', () => {
  it('[api:task-docs-routes] GET accepts the id and the ref, passes the cursor and the limit and returns the page', async () => {
    const { app, listTaskDocs } = create();

    const byId = await app.request(...send('GET', DOCS_URL(), undefined, BEARER));
    const byRef = await app.request(...send('GET', `${DOCS_URL('TASK-1')}?cursor=abc&limit=100`, undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(ItemReferencesOutput.parse(await byId.json())).toEqual(DOCS);
    expect(byRef.status).toBe(200);
    expect(listTaskDocs.mock.calls).toEqual([
      [ctxOf(byId), TASK.id, {}],
      [ctxOf(byRef), 'TASK-1', { cursor: 'abc', limit: 100 }],
    ]);
  });

  it('[api:task-docs-routes] GET refuses a limit outside 1 to 100 with 422 on query.limit, without calling the core', async () => {
    const { app, listTaskDocs } = create();

    for (const limit of ['0', '101']) {
      expect((await issuesOf(await app.request(...send('GET', `${DOCS_URL()}?limit=${limit}`, undefined, BEARER)))).map((issue) => issue.path)).toEqual([['query', 'limit']]);
    }
    expect(listTaskDocs).not.toHaveBeenCalled();
  });

  it('[api:task-docs-routes] POST passes the doc and the key to the core and answers 201; the repeat answers 200 with Idempotency-Replayed', async () => {
    const { app, createTaskDocLink } = create();
    const first = await app.request(...send('POST', DOCS_URL(), { docId: DOC_ID }));
    const replay = create({ createTaskDocLink: () => Promise.resolve({ response: LINK, replayed: true }) });
    const again = await replay.app.request(...send('POST', DOCS_URL(), { docId: DOC_ID }));

    expect(first.status).toBe(201);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(CreateTaskDocLinkResponse.parse(await first.json())).toEqual(LINK);
    expect(createTaskDocLink).toHaveBeenCalledWith(ctxOf(first), TASK.id, { docId: DOC_ID }, 'link-doc-1');
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
    expect(CreateTaskDocLinkResponse.parse(await again.json())).toEqual(LINK);
  });

  it('[api:task-docs-routes] DELETE passes the task, the link and the key and answers 200; the repeat carries Idempotency-Replayed', async () => {
    const { app, deleteTaskDocLink } = create();
    const first = await app.request(...send('DELETE', `${DOCS_URL()}/${LINK_ID}`));
    const replay = create({ deleteTaskDocLink: () => Promise.resolve({ response: REMOVED, replayed: true }) });
    const again = await replay.app.request(...send('DELETE', `${DOCS_URL()}/${LINK_ID}`));

    expect(first.status).toBe(200);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(DeleteTaskLinkResponse.parse(await first.json())).toEqual(REMOVED);
    expect(deleteTaskDocLink).toHaveBeenCalledWith(ctxOf(first), TASK.id, LINK_ID, 'link-doc-1');
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:task-docs-routes] the writes take only the UUID (the ref of the task or of the doc is 422) and require the key', async () => {
    const { app, createTaskDocLink, deleteTaskDocLink } = create();

    const docRef = await issuesOf(await app.request(...send('POST', DOCS_URL(), { docId: 'DOC-4' })));
    const taskRef = await issuesOf(await app.request(...send('POST', DOCS_URL('TASK-1'), { docId: DOC_ID })));
    const deleteRef = await issuesOf(await app.request(...send('DELETE', `${DOCS_URL('TASK-1')}/${LINK_ID}`)));
    const badLink = await issuesOf(await app.request(...send('DELETE', `${DOCS_URL()}/x`)));
    const noKey = await issuesOf(await app.request(...send('POST', DOCS_URL(), { docId: DOC_ID }, BEARER)));
    const deleteNoKey = await issuesOf(await app.request(...send('DELETE', `${DOCS_URL()}/${LINK_ID}`, undefined, BEARER)));

    expect(docRef.map((issue) => issue.path)).toEqual([['body', 'docId']]);
    expect(taskRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(deleteRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(badLink.map((issue) => issue.path)).toEqual([['path', 'linkId']]);
    expect(noKey).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(deleteNoKey).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(createTaskDocLink).not.toHaveBeenCalled();
    expect(deleteTaskDocLink).not.toHaveBeenCalled();
  });

  it('[api:task-docs-routes] the errors of the core: 422 with the code and the path, 404 for task, doc and link, 403 for an agent', async () => {
    const issue = (path: string, code: string): ValidationIssue[] => [{ path: [path], code }];
    const cases: { error: DomainFailure; issues?: ValidationIssue[]; status: number; resource?: string }[] = [
      { error: new DomainFailure(validation(issue('taskId', 'task_archived'))), issues: issue('taskId', 'task_archived'), status: 422 },
      { error: new DomainFailure(validation(issue('docId', 'already_linked'))), issues: issue('docId', 'already_linked'), status: 422 },
      { error: new DomainFailure(validation(issue('docId', 'links_limit'))), issues: issue('docId', 'links_limit'), status: 422 },
      { error: new DomainFailure(notFound('task')), status: 404, resource: 'task' },
      { error: new DomainFailure(notFound('doc')), status: 404, resource: 'doc' },
      { error: new DomainFailure(notFound('link')), status: 404, resource: 'link' },
      { error: new DomainFailure(forbidden()), status: 403 },
    ];
    for (const { error, issues: expected, status, resource } of cases) {
      const { app } = create({ createTaskDocLink: () => Promise.reject(error), deleteTaskDocLink: () => Promise.reject(error) });
      for (const response of [await app.request(...send('POST', DOCS_URL(), { docId: DOC_ID })), await app.request(...send('DELETE', `${DOCS_URL()}/${LINK_ID}`))]) {
        if (expected === undefined) expect(response.status).toBe(status);
        else expect(await issuesOf(response.clone())).toEqual(expected);
        if (resource !== undefined) expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource });
      }
    }
    const { app } = create({ listTaskDocs: () => Promise.reject(new DomainFailure(notFound('task'))) });
    expect((await app.request(...send('GET', DOCS_URL(), undefined, BEARER))).status).toBe(404);
  });

  it('[api:task-docs-routes] without a session the three routes give 401', async () => {
    const { app } = create();
    for (const [method, url] of [
      ['GET', DOCS_URL()],
      ['POST', DOCS_URL()],
      ['DELETE', `${DOCS_URL()}/${LINK_ID}`],
    ] as const) {
      expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    }
  });
});
