import { ErrorResponse, UndoAgentSessionPreview, conflict, forbidden, notFound, type ValidationIssue } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, ORIGIN, WORK_PERIOD, TASK, TOKEN, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const NOW = new Date('2026-11-06T12:00:00.000Z');
const OTHER_WORKSPACE = '019a0000-0000-7000-8000-00000000ffff';
const URL_OF = (sessionId: string = WORK_PERIOD.id, workspaceId: string = WORKSPACE_ID) => `/workspaces/${workspaceId}/agent-sessions/${sessionId}/undo`;
const KEY = { 'Idempotency-Key': 'undo-1' };

const PREVIEW = UndoAgentSessionPreview.parse({
  sessionId: WORK_PERIOD.id,
  items: [
    { itemId: TASK.id, ref: TASK.ref, title: TASK.title, effect: 'archive', reason: 'created_by_session', detail: null },
    { itemId: '019a0000-0000-7000-8000-000000001202', ref: 'TASK-2', title: 'Changed after', effect: 'preserve', reason: 'changed_after_session', detail: null },
    {
      itemId: '019a0000-0000-7000-8000-000000001202',
      ref: 'TASK-2',
      title: 'Changed after',
      effect: 'restore',
      reason: 'link_added_by_session',
      detail: { kind: 'link', relation: 'blocks', otherRef: null },
    },
  ],
  comments: [
    { commentId: '019a0000-0000-7000-8000-000000001301', taskId: TASK.id, taskRef: TASK.ref, excerpt: 'I reviewed', effect: 'delete', reason: 'comment_by_session' },
  ],
  docs: [{ docId: '019a0000-0000-7000-8000-000000001303', ref: 'DOC-4', title: 'Notes', effect: 'archive', reason: 'created_by_session' }],
  containers: [{ kind: 'list', id: '019a0000-0000-7000-8000-000000001302', name: 'Imported', effect: 'archive', reason: 'created_by_session' }],
  renames: [
    { kind: 'doc', id: '019a0000-0000-7000-8000-000000001303', ref: 'DOC-4', effect: 'restore', reason: 'renamed_by_session', detail: { kind: 'rename', from: 'Minutes', to: 'Notes' } },
  ],
  moves: [
    {
      kind: 'folder',
      id: '019a0000-0000-7000-8000-000000001304',
      ref: null,
      name: 'Construction',
      effect: 'restore',
      reason: 'changed_by_session',
      detail: { kind: 'move', from: ['Home'], to: ['Work'] },
    },
  ],
  alreadyUndone: 3,
});

function create(overrides: Partial<Core> = {}) {
  const previewUndoAgentSession = vi.fn<Core['previewUndoAgentSession']>(() => Promise.resolve(PREVIEW));
  const undoAgentSession = vi.fn<Core['undoAgentSession']>(() => Promise.resolve({ response: PREVIEW, replayed: false }));
  const test = createTestApp({ core: { previewUndoAgentSession, undoAgentSession, ...overrides }, clock: { now: () => NOW } });
  return { ...test, previewUndoAgentSession, undoAgentSession };
}

const post = (headers: Record<string, string> = { ...BEARER, ...KEY }, url = URL_OF()): [string, RequestInit] => [url, { method: 'POST', headers }];

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const error = await errorOf(response);
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('GET of the undo preview', () => {
  it('returns 200 with the core preview, passes the route session and the person’s actor, without key and without the clock', async () => {
    const { app, previewUndoAgentSession } = create();

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(200);
    expect(UndoAgentSessionPreview.parse(await response.json())).toEqual(PREVIEW);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(previewUndoAgentSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, WORK_PERIOD.id);
  });

  it('session the core does not find (from another workspace or nonexistent) gives 404 of agent_session', async () => {
    const { app } = create({ previewUndoAgentSession: () => Promise.reject(new DomainFailure(notFound('agent_session'))) });

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).details).toEqual({ resource: 'agent_session' });
  });

  it('the core that refuses the agent actor with forbidden becomes 403', async () => {
    const { app } = create({ previewUndoAgentSession: () => Promise.reject(new DomainFailure(forbidden())) });

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden');
  });

  it('requires the person’s session: without credentials gives 401, invalid token gives 401 and the cookie is valid; the core is only called in the last case', async () => {
    const { app, previewUndoAgentSession } = create();

    const none = await app.request(URL_OF());
    const invalid = await app.request(URL_OF(), { headers: { Authorization: `Bearer ${'X'.repeat(43)}` } });
    const cookie = await app.request(URL_OF(), { headers: { Cookie: `physalis_session=${TOKEN}` } });

    expect([none.status, invalid.status, cookie.status]).toEqual([401, 401, 200]);
    expect(previewUndoAgentSession).toHaveBeenCalledOnce();
  });

  it('workspace the person is not a member of gives 404 of workspace without calling the core', async () => {
    const { app, previewUndoAgentSession } = create();

    const response = await app.request(URL_OF(WORK_PERIOD.id, OTHER_WORKSPACE), { headers: BEARER });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    expect(previewUndoAgentSession).not.toHaveBeenCalled();
  });
});

describe('POST of the undo application', () => {
  it('returns 200 with the core response, without the repetition header, and passes the route session, the actor, the key and the API clock', async () => {
    const { app, undoAgentSession } = create();

    const response = await app.request(...post());

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(UndoAgentSessionPreview.parse(await response.json())).toEqual(PREVIEW);
    expect(undoAgentSession).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') },
      WORK_PERIOD.id,
      'undo-1',
      NOW,
    );
  });

  it('the repetition returns 200 with Idempotency-Replayed: true and the stored response', async () => {
    const { app } = create({ undoAgentSession: () => Promise.resolve({ response: PREVIEW, replayed: true }) });

    const response = await app.request(...post());

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(UndoAgentSessionPreview.parse(await response.json())).toEqual(PREVIEW);
  });

  it('does not read the body: a sent body does not change what the core receives', async () => {
    const { app, undoAgentSession } = create();

    const response = await app.request(...post({ ...BEARER, ...KEY, 'Content-Type': 'application/json' }));
    const withBody = await app.request(URL_OF(), jsonInit({ sessionId: OTHER_WORKSPACE }, { ...BEARER, ...KEY }));

    expect([response.status, withBody.status]).toEqual([200, 200]);
    expect(undoAgentSession.mock.calls.map((call) => call[1])).toEqual([WORK_PERIOD.id, WORK_PERIOD.id]);
  });

  it('the key used with another request becomes 409 with the reason idempotency', async () => {
    const reused = create({ undoAgentSession: () => Promise.reject(new DomainFailure(conflict('idempotency'))) });

    const response = await reused.app.request(...post());

    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'idempotency' });
  });

  it('session the core does not find gives 404 of agent_session, and the agent actor gives 403', async () => {
    const missing = create({ undoAgentSession: () => Promise.reject(new DomainFailure(notFound('agent_session'))) });
    const agent = create({ undoAgentSession: () => Promise.reject(new DomainFailure(forbidden())) });

    const notFoundResponse = await missing.app.request(...post());
    const forbiddenResponse = await agent.app.request(...post());

    expect(notFoundResponse.status).toBe(404);
    expect((await errorOf(notFoundResponse)).details).toEqual({ resource: 'agent_session' });
    expect(forbiddenResponse.status).toBe(403);
  });

  it('goes through the Origin check like every write: without Bearer and without Origin, or with an outside Origin, gives 403; invalid token, 401; cookie with an allowed Origin is valid', async () => {
    const { app, undoAgentSession } = create();

    const noCredential = await app.request(...post(KEY));
    const evil = await app.request(...post({ ...BEARER, ...KEY, Origin: 'http://evil.example' }));
    const invalid = await app.request(...post({ Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY }));
    const cookie = await app.request(...post({ Cookie: `physalis_session=${TOKEN}`, Origin: ORIGIN, ...KEY }));

    expect([noCredential.status, evil.status, invalid.status, cookie.status]).toEqual([403, 403, 401, 200]);
    expect(undoAgentSession).toHaveBeenCalledOnce();
  });

  it('workspace the person is not a member of gives 404 of workspace without calling the core', async () => {
    const { app, undoAgentSession } = create();

    const response = await app.request(...post({ ...BEARER, ...KEY }, URL_OF(WORK_PERIOD.id, OTHER_WORKSPACE)));

    expect(response.status).toBe(404);
    expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    expect(undoAgentSession).not.toHaveBeenCalled();
  });
});

describe('[api:undo-validation] validation of the undo routes', () => {
  it('[api:undo-validation] without the Idempotency-Key header, or with an invalid key, gives 422 on header.idempotency-key, without calling the core', async () => {
    const { app, undoAgentSession } = create();

    const missing = await app.request(...post(BEARER));
    const tooLong = await app.request(...post({ ...BEARER, 'Idempotency-Key': 'k'.repeat(201) }));
    const spaces = await app.request(...post({ ...BEARER, 'Idempotency-Key': 'has space' }));

    expect(await issuesOf(missing)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await issuesOf(tooLong)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect((await issuesOf(spaces)).map((issue) => issue.path)).toEqual([['header', 'idempotency-key']]);
    expect(undoAgentSession).not.toHaveBeenCalled();
  });

  it('[api:undo-validation] sessionId that is not a UUID gives 422 on path.sessionId in the preview and in the application, without echoing the value and without calling the core', async () => {
    const { app, previewUndoAgentSession, undoAgentSession } = create();

    const preview = await app.request(URL_OF('SECRET-id'), { headers: BEARER });
    const apply = await app.request(...post({ ...BEARER, ...KEY }, URL_OF('SECRET-id')));

    expect(await issuesOf(preview.clone())).toEqual([{ path: ['path', 'sessionId'], code: 'invalid_format' }]);
    expect(await issuesOf(apply.clone())).toEqual([{ path: ['path', 'sessionId'], code: 'invalid_format' }]);
    expect(await preview.text()).not.toContain('SECRET');
    expect(await apply.text()).not.toContain('SECRET');
    expect(previewUndoAgentSession).not.toHaveBeenCalled();
    expect(undoAgentSession).not.toHaveBeenCalled();
  });

  it('[api:undo-validation] workspaceId that is not a UUID gives 422 on path.workspaceId on both routes, without calling the core', async () => {
    const { app, previewUndoAgentSession, undoAgentSession } = create();

    const preview = await app.request(URL_OF(WORK_PERIOD.id, 'other'), { headers: BEARER });
    const apply = await app.request(...post({ ...BEARER, ...KEY }, URL_OF(WORK_PERIOD.id, 'other')));

    expect((await issuesOf(preview)).map((issue) => issue.path)).toEqual([['path', 'workspaceId']]);
    expect((await issuesOf(apply)).map((issue) => issue.path)).toEqual([['path', 'workspaceId']]);
    expect(previewUndoAgentSession).not.toHaveBeenCalled();
    expect(undoAgentSession).not.toHaveBeenCalled();
  });
});
