import { ConnectionId, CreateConnectionResponse, ErrorResponse, WorkPeriodOutput, forbidden, notFound, validation } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ACTOR_ID,
  AGENT_ACTOR,
  BEARER,
  CONNECTION,
  MCP_TOKEN_TEXT,
  OTHER_WORKSPACE_ID,
  WORKSPACE_ID,
  WORK_PERIOD,
  createTestApp,
  jsonInit,
} from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const CONNECTIONS = `${BASE}/connections`;
const SESSIONS = `${BASE}/agent-sessions`;
const KEY = { 'Idempotency-Key': 'key-1' };
const NOW = new Date('2026-11-06T12:00:00.000Z');

const CONNECTION_BODY = { name: 'Claude Code', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], expiresInDays: 90 };

function create(overrides: Partial<Core> = {}) {
  const createConnection = vi.fn<Core['createConnection']>(() => Promise.resolve({ response: { token: MCP_TOKEN_TEXT, connection: CONNECTION }, replayed: false }));
  const listConnections = vi.fn<Core['listConnections']>(() => Promise.resolve([CONNECTION]));
  const getConnection = vi.fn<Core['getConnection']>(() => Promise.resolve(CONNECTION));
  const updateConnection = vi.fn<Core['updateConnection']>(() => Promise.resolve({ response: CONNECTION, replayed: false }));
  const revokeConnection = vi.fn<Core['revokeConnection']>(() => Promise.resolve({ response: CONNECTION, replayed: false }));
  const listWorkPeriods = vi.fn<Core['listWorkPeriods']>(() => Promise.resolve({ items: [WORK_PERIOD], nextCursor: null }));
  const getWorkPeriod = vi.fn<Core['getWorkPeriod']>(() => Promise.resolve(WORK_PERIOD));
  const core = { createConnection, listConnections, getConnection, updateConnection, revokeConnection, listWorkPeriods, getWorkPeriod, ...overrides };
  const test = createTestApp({ core, clock: { now: () => NOW } });
  return { ...test, createConnection, listConnections, getConnection, updateConnection, revokeConnection, listWorkPeriods, getWorkPeriod };
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('connections', () => {
  it('create returns 201 with the token text and the summary, with Cache-Control: no-store, and calls the core with the key and the API clock', async () => {
    const { app, createConnection } = create();

    const response = await app.request(CONNECTIONS, jsonInit(CONNECTION_BODY, { ...BEARER, ...KEY }));

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    const body = CreateConnectionResponse.parse(await response.json());
    expect(body.token).toBe(MCP_TOKEN_TEXT);
    expect(body.connection).toEqual(CONNECTION);
    expect(createConnection).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') }, CONNECTION_BODY, 'key-1', NOW);
  });

  it('without expiresInDays the core gets the default of 90 days', async () => {
    const { app, createConnection } = create();

    await app.request(CONNECTIONS, jsonInit({ name: 'Claude Code', scopes: [], places: [{ kind: 'workspace' }] }, { ...BEARER, ...KEY }));

    expect(createConnection.mock.calls[0]?.[1]).toEqual({ name: 'Claude Code', scopes: [], places: [{ kind: 'workspace' }], expiresInDays: 90 });
  });

  it('repeating the creation returns 200 with Idempotency-Replayed: true, Cache-Control: no-store and only the summary, without the token field', async () => {
    const { app } = create({ createConnection: () => Promise.resolve({ response: { connection: CONNECTION }, replayed: true }) });

    const response = await app.request(CONNECTIONS, jsonInit(CONNECTION_BODY, { ...BEARER, ...KEY }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBe('true');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ connection: CONNECTION });
    expect(text).not.toContain('"token":');
  });

  it('listing and reading return the core summaries with the API clock, without the token field', async () => {
    const { app, listConnections, getConnection } = create();

    const list = await app.request(CONNECTIONS, { headers: BEARER });
    const one = await app.request(`${CONNECTIONS}/${CONNECTION.id}`, { headers: BEARER });

    expect(await list.json()).toEqual({ items: [CONNECTION] });
    expect(await one.json()).toEqual(CONNECTION);
    expect(listConnections).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID }), NOW);
    expect(getConnection).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), CONNECTION.id, NOW);
  });

  it('editing passes the route id, the body, the key and the clock; the repetition carries Idempotency-Replayed: true', async () => {
    const { app, updateConnection } = create();
    const patch = { name: 'Claude Desktop', places: [{ kind: 'space', id: '019a0000-0000-7000-8000-000000000201' }] };

    const response = await app.request(`${CONNECTIONS}/${CONNECTION.id}`, { ...jsonInit(patch, { ...BEARER, ...KEY }), method: 'PATCH' });

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(await response.json()).toEqual(CONNECTION);
    expect(updateConnection).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID }), CONNECTION.id, patch, 'key-1', NOW);

    const { app: again } = create({ updateConnection: () => Promise.resolve({ response: CONNECTION, replayed: true }) });
    const replay = await again.request(`${CONNECTIONS}/${CONNECTION.id}`, { ...jsonInit({ name: 'Another' }, { ...BEARER, ...KEY }), method: 'PATCH' });
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('revoking returns 200 with the revoked connection, passes the id, the key and the clock; the repetition carries Idempotency-Replayed: true', async () => {
    const revoked = { ...CONNECTION, revokedAt: NOW.toISOString() };
    const revokeConnection = vi.fn<Core['revokeConnection']>(() => Promise.resolve({ response: revoked, replayed: false }));
    const { app } = create({ revokeConnection });
    const init = { method: 'DELETE', headers: { ...BEARER, ...KEY } };

    const response = await app.request(`${CONNECTIONS}/${CONNECTION.id}`, init);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(revoked);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(revokeConnection).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), CONNECTION.id, 'key-1', NOW);

    const { app: again } = create({ revokeConnection: () => Promise.resolve({ response: revoked, replayed: true }) });
    const replay = await again.request(`${CONNECTIONS}/${CONNECTION.id}`, init);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('the writes require Idempotency-Key and a UUID id, with 422 on the field path, without calling the core', async () => {
    const { app, revokeConnection, updateConnection } = create();

    const noKey = await app.request(`${CONNECTIONS}/${CONNECTION.id}`, { method: 'DELETE', headers: BEARER });
    const badId = await app.request(`${CONNECTIONS}/not-a-uuid`, { method: 'DELETE', headers: { ...BEARER, ...KEY } });
    const noKeyPatch = await app.request(`${CONNECTIONS}/${CONNECTION.id}`, { ...jsonInit({ name: 'x' }, BEARER), method: 'PATCH' });

    expect((await errorOf(noKey)).details?.issues).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await errorOf(badId)).details?.issues).toEqual([{ path: ['path', 'connectionId'], code: 'invalid_format' }]);
    expect((await errorOf(noKeyPatch)).details?.issues).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect(revokeConnection).not.toHaveBeenCalled();
    expect(updateConnection).not.toHaveBeenCalled();
  });

  it('a connection from another workspace or nonexistent gives 404 with the connection resource', async () => {
    const { app } = create({ revokeConnection: () => Promise.reject(new DomainFailure(notFound('connection'))) });

    const response = await app.request(`${CONNECTIONS}/${ConnectionId.parse(CONNECTION.id)}`, { method: 'DELETE', headers: { ...BEARER, ...KEY } });

    expect(response.status).toBe(404);
    expect((await errorOf(response)).details).toEqual({ resource: 'connection' });
  });

  it('the workspace and the actor come from the route and the person’s session: extra body fields do not replace them', async () => {
    const { app, createConnection } = create();

    await app.request(CONNECTIONS, jsonInit({ ...CONNECTION_BODY, workspaceId: OTHER_WORKSPACE_ID, actorId: AGENT_ACTOR.id }, { ...BEARER, ...KEY }));

    expect(createConnection.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
    expect(createConnection.mock.calls[0]?.[1]).toEqual(CONNECTION_BODY);
  });

  it('the core that refuses the agent actor with forbidden becomes 403', async () => {
    const { app } = create({ listConnections: () => Promise.reject(new DomainFailure(forbidden())) });

    const response = await app.request(CONNECTIONS, { headers: BEARER });

    expect(response.status).toBe(403);
  });
});

describe('[api:connection-validation] invalid scopes, places, validity and edits give 422 with the path', () => {
  it('[api:connection-validation] unknown or repeated scope, place without id or of unknown kind, validity outside the choices and no name give 422, without calling the core', async () => {
    const { app, createConnection } = create();
    const post = async (patch: Record<string, unknown>) => (await errorOf(await app.request(CONNECTIONS, jsonInit({ ...CONNECTION_BODY, ...patch }, { ...BEARER, ...KEY })))).details?.issues;

    expect(await post({ scopes: ['tasks:write', 'tasks:delete'] })).toEqual([{ path: ['body', 'scopes', '1'], code: 'invalid_value' }]);
    expect(await post({ scopes: ['tasks:write', 'tasks:write'] })).toEqual([{ path: ['body', 'scopes'], code: 'custom' }]);
    expect(await post({ places: [{ kind: 'space' }] })).toEqual([{ path: ['body', 'places', '0', 'id'], code: 'invalid_type' }]);
    expect(await post({ places: [{ kind: 'task', id: ACTOR_ID }] })).toEqual([{ path: ['body', 'places', '0', 'kind'], code: 'invalid_union' }]);
    expect(await post({ places: [] })).toEqual([{ path: ['body', 'places'], code: 'too_small' }]);
    expect(await post({ expiresInDays: 7 })).toEqual([{ path: ['body', 'expiresInDays'], code: 'invalid_union' }]);
    expect(await post({ name: '   ' })).toEqual([{ path: ['body', 'name'], code: 'too_small' }]);
    expect(createConnection).not.toHaveBeenCalled();
  });

  it('[api:connection-validation] an edit without name, scopes or places gives 422, and the validity does not change by the edit', async () => {
    const { app, updateConnection } = create();
    const patch = async (body: unknown) =>
      (await errorOf(await app.request(`${CONNECTIONS}/${CONNECTION.id}`, { ...jsonInit(body, { ...BEARER, ...KEY }), method: 'PATCH' }))).details?.issues;

    expect(await patch({})).toEqual([{ path: ['body'], code: 'custom' }]);
    expect(await patch({ expiresInDays: 30 })).toEqual([{ path: ['body'], code: 'custom' }]);
    expect(updateConnection).not.toHaveBeenCalled();
  });

  it('[api:connection-validation] the core rules become 422 with the path they point to', async () => {
    const { app } = create({ createConnection: () => Promise.reject(new DomainFailure(validation([{ path: ['places'], code: 'too_many_places' }]))) });

    const response = await app.request(CONNECTIONS, jsonInit(CONNECTION_BODY, { ...BEARER, ...KEY }));

    expect(response.status).toBe(422);
    expect((await errorOf(response)).details?.issues).toEqual([{ path: ['places'], code: 'too_many_places' }]);
  });
});

describe('work periods', () => {
  it('listing requires the connection and returns the core periods with the API clock; reading one too', async () => {
    const { app, listWorkPeriods, getWorkPeriod } = create();

    const list = await app.request(`${SESSIONS}?connectionId=${CONNECTION.id}`, { headers: BEARER });
    const one = await app.request(`${SESSIONS}/${WORK_PERIOD.id}`, { headers: BEARER });
    const without = await app.request(SESSIONS, { headers: BEARER });

    expect(await list.json()).toEqual({ items: [WORK_PERIOD], nextCursor: null });
    expect(WorkPeriodOutput.parse(await one.json())).toEqual(WORK_PERIOD);
    expect(listWorkPeriods).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), CONNECTION.id, {}, NOW);
    expect(getWorkPeriod).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), WORK_PERIOD.id, NOW);
    expect(without.status).toBe(422);
    expect((await errorOf(without)).details?.issues).toEqual([{ path: ['query', 'connectionId'], code: 'invalid_type' }]);
    expect(listWorkPeriods).toHaveBeenCalledTimes(1);
  });

  it('[api:work-periods-page] the listing passes the cursor and the limit to the core and refuses a limit out of the range', async () => {
    const { app, listWorkPeriods } = create();

    const page = await app.request(`${SESSIONS}?connectionId=${CONNECTION.id}&limit=5&cursor=next`, { headers: BEARER });
    const tooMany = await app.request(`${SESSIONS}?connectionId=${CONNECTION.id}&limit=101`, { headers: BEARER });
    const none = await app.request(`${SESSIONS}?connectionId=${CONNECTION.id}&limit=0`, { headers: BEARER });

    expect(page.status).toBe(200);
    expect(listWorkPeriods).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), CONNECTION.id, { limit: 5, cursor: 'next' }, NOW);
    expect(tooMany.status).toBe(422);
    expect(none.status).toBe(422);
    expect(listWorkPeriods).toHaveBeenCalledTimes(1);
  });

  it('a period from another workspace or nonexistent gives 404 with the agent_session resource; the id must be a UUID', async () => {
    const getWorkPeriod = vi.fn<Core['getWorkPeriod']>(() => Promise.reject(new DomainFailure(notFound('agent_session'))));
    const { app } = create({ getWorkPeriod });

    const missing = await app.request(`${SESSIONS}/${WORK_PERIOD.id}`, { headers: BEARER });
    const badId = await app.request(`${SESSIONS}/not-a-uuid`, { headers: BEARER });

    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'agent_session' });
    expect((await errorOf(badId)).details?.issues).toEqual([{ path: ['path', 'sessionId'], code: 'invalid_format' }]);
    expect(getWorkPeriod).toHaveBeenCalledTimes(1);
  });

  it('opening, closing and extending a session are routes that no longer exist', async () => {
    const { app } = create();

    const responses = [
      await app.request(SESSIONS, jsonInit({ name: 'x' }, { ...BEARER, ...KEY })),
      await app.request(`${SESSIONS}/${WORK_PERIOD.id}/end`, { method: 'POST', headers: { ...BEARER, ...KEY } }),
      await app.request(`${SESSIONS}/${WORK_PERIOD.id}/extend`, jsonInit({}, { ...BEARER, ...KEY })),
      await app.request(`${BASE}/mcp-tokens`, { headers: BEARER }),
    ];

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
  });
});

describe('administration: the person’s session and workspace', () => {
  it('workspace the person is not a member of gives 404 on all connection and period routes, without calling the core', async () => {
    const test = create();
    const { app } = test;
    const stranger = `/workspaces/${OTHER_WORKSPACE_ID}`;

    const responses = [
      await app.request(`${stranger}/connections`, { headers: BEARER }),
      await app.request(`${stranger}/connections`, jsonInit(CONNECTION_BODY, { ...BEARER, ...KEY })),
      await app.request(`${stranger}/connections/${CONNECTION.id}`, { headers: BEARER }),
      await app.request(`${stranger}/connections/${CONNECTION.id}`, { ...jsonInit({ name: 'x' }, { ...BEARER, ...KEY }), method: 'PATCH' }),
      await app.request(`${stranger}/connections/${CONNECTION.id}`, { method: 'DELETE', headers: { ...BEARER, ...KEY } }),
      await app.request(`${stranger}/agent-sessions?connectionId=${CONNECTION.id}`, { headers: BEARER }),
      await app.request(`${stranger}/agent-sessions/${WORK_PERIOD.id}`, { headers: BEARER }),
    ];

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    }
    const calls = [test.createConnection, test.listConnections, test.getConnection, test.updateConnection, test.revokeConnection, test.listWorkPeriods, test.getWorkPeriod];
    expect(calls.map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('all connection and period routes require the person’s session: without credentials or with an unknown token gives 401', async () => {
    const { app } = create();
    const requests: [string, string][] = [
      ['GET', CONNECTIONS],
      ['POST', CONNECTIONS],
      ['GET', `${CONNECTIONS}/${CONNECTION.id}`],
      ['PATCH', `${CONNECTIONS}/${CONNECTION.id}`],
      ['DELETE', `${CONNECTIONS}/${CONNECTION.id}`],
      ['GET', `${SESSIONS}?connectionId=${CONNECTION.id}`],
      ['GET', `${SESSIONS}/${WORK_PERIOD.id}`],
    ];
    const unknown = { Authorization: `Bearer ${'X'.repeat(43)}`, ...KEY };

    for (const [method, path] of requests) {
      const response = await app.request(path, { method, headers: unknown });
      expect([method, path, response.status]).toEqual([method, path, 401]);
    }
  });

  it('the connection token in Bearer does not go through the person’s session: gives 401 and the core is never asked whether the token is valid', async () => {
    const authenticateMcpToken = vi.fn<Core['authenticateMcpToken']>();
    const { app, listConnections } = create({ authenticateMcpToken });

    const response = await app.request(CONNECTIONS, { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } });

    expect(response.status).toBe(401);
    expect(authenticateMcpToken).not.toHaveBeenCalled();
    expect(listConnections).not.toHaveBeenCalled();
  });
});
