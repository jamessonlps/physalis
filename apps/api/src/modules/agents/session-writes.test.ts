import { ActivityId, ErrorResponse, ListSessionWritesOutput, SpaceId, forbidden, notFound, validation, type SessionWrite } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, WORK_PERIOD, TASK, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';

const URL_OF = (sessionId: string = WORK_PERIOD.id, query = '') => `/workspaces/${WORKSPACE_ID}/agent-sessions/${sessionId}/writes${query}`;
const SPACE_ID = SpaceId.parse('019a0000-0000-7000-8000-000000001501');
const LIST_ID = '019a0000-0000-7000-8000-000000001502';
const ACTIVITY = (n: number) => ActivityId.parse(`019a0000-0000-7000-8000-00000000160${String(n)}`);

const WRITES: SessionWrite[] = [
  {
    id: ACTIVITY(4),
    operation: 'create_doc',
    createdAt: '2026-11-09T12:04:00.000Z',
    target: { kind: 'doc', id: '019a0000-0000-7000-8000-000000001503', ref: 'DOC-2', name: 'Meeting notes', spaceId: SPACE_ID, folderId: null, listId: null },
    changes: [],
    move: null,
  },
  {
    id: ACTIVITY(3),
    operation: 'update_task',
    createdAt: '2026-11-09T12:03:00.000Z',
    target: { kind: 'task', id: TASK.id, ref: TASK.ref, name: TASK.title, spaceId: SPACE_ID, folderId: null, listId: TASK.listId },
    changes: [{ field: 'priority', from: null, to: 'high' }],
    move: null,
  },
  {
    id: ACTIVITY(2),
    operation: 'create_list',
    createdAt: '2026-11-09T12:02:00.000Z',
    target: { kind: 'list', id: LIST_ID, ref: null, name: 'Shopping', spaceId: SPACE_ID, folderId: null, listId: null },
    changes: [],
    move: null,
  },
];

function create(listSessionWrites: ApiCore['listSessionWrites']) {
  const spy = vi.fn<ApiCore['listSessionWrites']>(listSessionWrites);
  return { ...createTestApp({ core: { listSessionWrites: spy } }), listSessionWrites: spy };
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:session-writes] GET /agent-sessions/{sessionId}/writes', () => {
  it('[api:session-writes] returns 200 with the core writes (target, place and changes) and the nextCursor', async () => {
    const page = { items: WRITES, nextCursor: 'next', totals: [] };
    const { app } = create(() => Promise.resolve(page));

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(200);
    expect(ListSessionWritesOutput.parse(await response.json())).toEqual(page);
  });

  it('[api:session-totals] the route passes the totals of the whole session as the core gave them, also with the empty page and on the last page', async () => {
    const totals = [
      { operation: 'create_doc' as const, count: 1 },
      { operation: 'create_task' as const, count: 62 },
      { operation: 'update_task' as const, count: 4 },
    ];
    const { app } = create((_ctx, _sessionId, input) => Promise.resolve({ items: input.cursor === undefined ? WRITES : [], nextCursor: null, totals }));

    const first = await app.request(URL_OF(), { headers: BEARER });
    const later = await app.request(URL_OF(WORK_PERIOD.id, '?cursor=another&limit=1'), { headers: BEARER });

    expect(ListSessionWritesOutput.parse(await first.json()).totals).toEqual(totals);
    expect(await later.json()).toEqual({ items: [], nextCursor: null, totals });
  });

  it('[api:session-writes] passes the route session, the cursor and the limit, with the person’s actor, and without them when they do not come', async () => {
    const { app, listSessionWrites } = create(() => Promise.resolve({ items: [], nextCursor: null, totals: [] }));

    const first = await app.request(URL_OF(WORK_PERIOD.id, '?limit=3&cursor=abc'), { headers: BEARER });
    await app.request(URL_OF(), { headers: BEARER });
    await app.request(URL_OF(WORK_PERIOD.id, '?cursor=so'), { headers: BEARER });
    await app.request(URL_OF(WORK_PERIOD.id, '?limit=7'), { headers: BEARER });

    expect(listSessionWrites.mock.calls[0]).toEqual([{ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: first.headers.get('X-Trace-Id') }, WORK_PERIOD.id, { limit: 3, cursor: 'abc' }]);
    expect(listSessionWrites.mock.calls.slice(1).map((call) => call[2])).toEqual([{}, { cursor: 'so' }, { limit: 7 }]);
  });

  it('[api:session-writes] the last page brings nextCursor null and a session without writes returns the empty list', async () => {
    const { app } = create(() => Promise.resolve({ items: [], nextCursor: null, totals: [] }));

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(await response.json()).toEqual({ items: [], nextCursor: null, totals: [] });
  });

  it('[api:session-writes] the agent the core refuses gets 403 forbidden', async () => {
    const { app } = create(() => Promise.reject(new DomainFailure(forbidden())));

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(403);
    expect((await errorOf(response)).code).toBe('forbidden');
  });

  it('[api:session-writes] session from another workspace or that does not exist gives 404 of agent_session', async () => {
    const { app } = create(() => Promise.reject(new DomainFailure(notFound('agent_session'))));

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).details).toEqual({ resource: 'agent_session' });
  });

  it('[api:session-writes] cursor that the core refuses gives 422 on cursor', async () => {
    const { app } = create(() => Promise.reject(new DomainFailure(validation([{ path: ['cursor'], code: 'cursor_query_mismatch' }]))));

    const response = await app.request(URL_OF(WORK_PERIOD.id, '?cursor=from-another-session'), { headers: BEARER });

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
  });

  it('[api:session-writes] session id out of format, limit outside 1 to 100 and empty cursor are 422, without calling the core', async () => {
    const { app, listSessionWrites } = create(() => Promise.reject(new Error('should not be called')));

    const bad = [URL_OF('session-1'), URL_OF(WORK_PERIOD.id, '?limit=0'), URL_OF(WORK_PERIOD.id, '?limit=101'), URL_OF(WORK_PERIOD.id, '?limit=x'), URL_OF(WORK_PERIOD.id, '?cursor=')];
    for (const url of bad) expect((await app.request(url, { headers: BEARER })).status, url).toBe(422);
    expect(listSessionWrites).not.toHaveBeenCalled();
  });

  it('[api:session-writes] requires the person’s session: without credentials 401, and the token only works with the right header', async () => {
    const { app, listSessionWrites } = create(() => Promise.resolve({ items: [], nextCursor: null, totals: [] }));

    expect((await app.request(URL_OF())).status).toBe(401);
    expect((await app.request(URL_OF(), { headers: { Authorization: `Bearer ${'X'.repeat(43)}` } })).status).toBe(401);
    expect(listSessionWrites).not.toHaveBeenCalled();
  });

  it('[api:session-writes] core result outside the contract (an instant that is not a date) becomes 500 instead of leaving', async () => {
    const first = WRITES[0];
    if (first === undefined) throw new Error('unreachable');
    const { app } = create(() => Promise.resolve({ items: [{ ...first, createdAt: 'yesterday' }], nextCursor: null, totals: [] }));

    const response = await app.request(URL_OF(), { headers: BEARER });

    expect(response.status).toBe(500);
    expect((await errorOf(response)).code).toBe('internal');
  });
});
