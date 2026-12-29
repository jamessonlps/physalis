import {
  CreateTaskLinkResponse,
  DeleteTaskLinkResponse,
  ErrorResponse,
  forbidden,
  LinkCandidatesOutput,
  notFound,
  TaskLinksOutput,
  validation,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const OTHER_ID = '019a0000-0000-7000-8000-000000001999';
const LINK_ID = '019a0000-0000-7000-8000-000000009901';
const KEY = { 'Idempotency-Key': 'link-1' };

const LINKED = { id: OTHER_ID, ref: 'TASK-2', title: 'Other', listId: TASK.listId, statusId: TASK.statusId, statusGroup: 'active' };
const LINK = CreateTaskLinkResponse.parse({ id: LINK_ID, relation: 'blocks', task: LINKED });
const LINKS = TaskLinksOutput.parse({ taskId: TASK.id, items: [LINK] });
const CANDIDATES = LinkCandidatesOutput.parse({ items: [LINKED] });
const REMOVED = DeleteTaskLinkResponse.parse({ id: LINK_ID });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const listTaskLinks = vi.fn<ApiCore['listTaskLinks']>(() => Promise.resolve(LINKS));
  const createTaskLink = vi.fn<ApiCore['createTaskLink']>(() => Promise.resolve({ response: LINK, replayed: false }));
  const deleteTaskLink = vi.fn<ApiCore['deleteTaskLink']>(() => Promise.resolve({ response: REMOVED, replayed: false }));
  const listLinkCandidates = vi.fn<ApiCore['listLinkCandidates']>(() => Promise.resolve(CANDIDATES));
  return { ...createTestApp({ core: { listTaskLinks, createTaskLink, deleteTaskLink, listLinkCandidates, ...overrides } }), listTaskLinks, createTaskLink, deleteTaskLink, listLinkCandidates };
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
const LINKS_URL = (task: string = TASK.id) => `${BASE}/tasks/${task}/links`;
const CANDIDATES_URL = (query = '', task: string = TASK.id) => `${BASE}/tasks/${task}/link-candidates${query}`;
const BODY = { relation: 'blocks', otherTaskId: OTHER_ID };

describe('[api:dependencies] the routes for links between tasks', () => {
  it('[api:dependencies] GET accepts the id and the ref, returns the links and passes the session context to the core', async () => {
    const { app, listTaskLinks } = create();

    const byId = await app.request(...send('GET', LINKS_URL(), undefined, BEARER));
    const byRef = await app.request(...send('GET', LINKS_URL('TASK-1'), undefined, BEARER));

    expect(byId.status).toBe(200);
    expect(TaskLinksOutput.parse(await byId.json())).toEqual(LINKS);
    expect(byRef.status).toBe(200);
    expect(listTaskLinks.mock.calls.map((call) => call[1])).toEqual([TASK.id, 'TASK-1']);
    expect(listTaskLinks.mock.calls[0]?.[0]).toEqual(ctxOf(byId));
  });

  it('[api:dependencies] POST validates the body, passes the relation, the other task and the key to the core and returns 201 with the link', async () => {
    const { app, createTaskLink } = create();

    const response = await app.request(...send('POST', LINKS_URL(), BODY));

    expect(response.status).toBe(201);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(CreateTaskLinkResponse.parse(await response.json())).toEqual(LINK);
    expect(createTaskLink).toHaveBeenCalledWith(ctxOf(response), TASK.id, BODY, 'link-1');
  });

  it('[api:dependencies] the repeat of the POST returns 200 with Idempotency-Replayed: true and the same link', async () => {
    const { app } = create({ createTaskLink: () => Promise.resolve({ response: LINK, replayed: true }) });

    const response = await app.request(...send('POST', LINKS_URL(), BODY));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(CreateTaskLinkResponse.parse(await response.json())).toEqual(LINK);
  });

  it('[api:dependencies] DELETE passes the task, the link and the key to the core and returns 200; the repeat carries Idempotency-Replayed', async () => {
    const { app, deleteTaskLink } = create();
    const first = await app.request(...send('DELETE', `${LINKS_URL()}/${LINK_ID}`, undefined));
    const replayApp = create({ deleteTaskLink: () => Promise.resolve({ response: REMOVED, replayed: true }) });
    const again = await replayApp.app.request(...send('DELETE', `${LINKS_URL()}/${LINK_ID}`, undefined));

    expect(first.status).toBe(200);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(DeleteTaskLinkResponse.parse(await first.json())).toEqual(REMOVED);
    expect(deleteTaskLink).toHaveBeenCalledWith(ctxOf(first), TASK.id, LINK_ID, 'link-1');
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:dependencies] the writes require Idempotency-Key: without it, 422 on header.idempotency-key and the core is not called', async () => {
    const { app, createTaskLink, deleteTaskLink } = create();

    const post = await issuesOf(await app.request(...send('POST', LINKS_URL(), BODY, BEARER)));
    const del = await issuesOf(await app.request(...send('DELETE', `${LINKS_URL()}/${LINK_ID}`, undefined, BEARER)));

    expect(post).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(del).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(createTaskLink).not.toHaveBeenCalled();
    expect(deleteTaskLink).not.toHaveBeenCalled();
  });

  it('[api:dependencies] an invalid body gives 422 at the field path, and the ref only applies to reads (on writes it is 422 on path.task)', async () => {
    const { app, createTaskLink, deleteTaskLink } = create();

    const relation = await issuesOf(await app.request(...send('POST', LINKS_URL(), { relation: 'duplicates', otherTaskId: OTHER_ID })));
    const byRef = await issuesOf(await app.request(...send('POST', LINKS_URL(), { relation: 'blocks', otherTaskId: 'TASK-2' })));
    const empty = await issuesOf(await app.request(...send('POST', LINKS_URL(), {})));
    const taskRef = await issuesOf(await app.request(...send('POST', LINKS_URL('TASK-1'), BODY)));
    const deleteRef = await issuesOf(await app.request(...send('DELETE', `${LINKS_URL('TASK-1')}/${LINK_ID}`, undefined)));
    const badLink = await issuesOf(await app.request(...send('DELETE', `${LINKS_URL()}/x`, undefined)));

    expect(relation.map((issue) => issue.path)).toEqual([['body', 'relation']]);
    expect(byRef.map((issue) => issue.path)).toEqual([['body', 'otherTaskId']]);
    expect(empty.map((issue) => issue.path)).toEqual([['body', 'relation'], ['body', 'otherTaskId']]);
    expect(taskRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(deleteRef.map((issue) => issue.path)).toEqual([['path', 'task']]);
    expect(badLink.map((issue) => issue.path)).toEqual([['path', 'linkId']]);
    expect(createTaskLink).not.toHaveBeenCalled();
    expect(deleteTaskLink).not.toHaveBeenCalled();
  });

  it('[api:dependencies] the errors of the core arrive in the format of the API: 422 with the code and the path, 404 for task and link, 403 for agent', async () => {
    const issues = (path: (string | number)[], code: string): ValidationIssue[] => [{ path, code }];
    const cases: { error: DomainFailure; issues?: ValidationIssue[]; status: number; resource?: string }[] = [
      { error: new DomainFailure(validation(issues(['taskId'], 'task_archived'))), issues: issues(['taskId'], 'task_archived'), status: 422 },
      { error: new DomainFailure(validation(issues(['otherTaskId'], 'self_link'))), issues: issues(['otherTaskId'], 'self_link'), status: 422 },
      { error: new DomainFailure(validation(issues(['otherTaskId'], 'already_linked'))), issues: issues(['otherTaskId'], 'already_linked'), status: 422 },
      { error: new DomainFailure(validation(issues(['otherTaskId'], 'opposite_link'))), issues: issues(['otherTaskId'], 'opposite_link'), status: 422 },
      { error: new DomainFailure(validation(issues(['otherTaskId'], 'would_cycle'))), issues: issues(['otherTaskId'], 'would_cycle'), status: 422 },
      { error: new DomainFailure(validation(issues(['otherTaskId'], 'links_limit'))), issues: issues(['otherTaskId'], 'links_limit'), status: 422 },
      { error: new DomainFailure(notFound('task')), status: 404, resource: 'task' },
      { error: new DomainFailure(notFound('link')), status: 404, resource: 'link' },
      { error: new DomainFailure(forbidden()), status: 403 },
    ];

    for (const { error, issues: expected, status, resource } of cases) {
      const { app } = create({ createTaskLink: () => Promise.reject(error), deleteTaskLink: () => Promise.reject(error) });
      for (const response of [await app.request(...send('POST', LINKS_URL(), BODY)), await app.request(...send('DELETE', `${LINKS_URL()}/${LINK_ID}`, undefined))]) {
        if (expected === undefined) expect(response.status).toBe(status);
        else expect(await issuesOf(response.clone())).toEqual(expected);
        if (resource !== undefined) expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource });
      }
    }
    const { app } = create({ listTaskLinks: () => Promise.reject(new DomainFailure(notFound('task'))) });
    const missing = await app.request(...send('GET', LINKS_URL(), undefined, BEARER));
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'task' });
  });

  it('[api:dependencies] the candidates accept the id and the ref, pass q and limit to the core and refuse a limit outside 1 to 500', async () => {
    const { app, listLinkCandidates } = create();

    const plain = await app.request(...send('GET', CANDIDATES_URL(), undefined, BEARER));
    const filtered = await app.request(...send('GET', CANDIDATES_URL('?q=invoice&limit=500', 'TASK-1'), undefined, BEARER));
    const tooMany = await issuesOf(await app.request(...send('GET', CANDIDATES_URL('?limit=501'), undefined, BEARER)));
    const zero = await issuesOf(await app.request(...send('GET', CANDIDATES_URL('?limit=0'), undefined, BEARER)));
    const emptyTerm = await issuesOf(await app.request(...send('GET', CANDIDATES_URL('?q='), undefined, BEARER)));

    expect(plain.status).toBe(200);
    expect(LinkCandidatesOutput.parse(await plain.json())).toEqual(CANDIDATES);
    expect(listLinkCandidates.mock.calls).toEqual([
      [ctxOf(plain), TASK.id, {}],
      [ctxOf(filtered), 'TASK-1', { q: 'invoice', limit: 500 }],
    ]);
    expect(tooMany.map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect(zero.map((issue) => issue.path)).toEqual([['query', 'limit']]);
    expect(emptyTerm.map((issue) => issue.path)).toEqual([['query', 'q']]);
    const { app: missing } = create({ listLinkCandidates: () => Promise.reject(new DomainFailure(notFound('task'))) });
    expect((await missing.request(...send('GET', CANDIDATES_URL(), undefined, BEARER))).status).toBe(404);
  });

  it('[api:dependencies] without a session all four routes give 401', async () => {
    const { app } = create();

    for (const [method, url] of [
      ['GET', LINKS_URL()],
      ['POST', LINKS_URL()],
      ['DELETE', `${LINKS_URL()}/${LINK_ID}`],
      ['GET', CANDIDATES_URL()],
    ] as const) {
      expect((await app.request(url, { method, headers: { Origin: ORIGIN } })).status, `${method} ${url}`).toBe(401);
    }
  });
});
