import {
  ConnectionSummary,
  CreateConnectionResponse,
  ErrorResponse,
  ListConnectionsOutput,
  ListWorkPeriodsOutput,
  MCP_TOKEN_PATTERN,
  WorkPeriodOutput,
} from '@physalis/contracts';
import { createCore, DomainFailure, type ApiCore } from '@physalis/core';
import {
  adminActivity,
  connectionRows,
  createCoreFixture,
  grantAgentSession,
  openTestDb,
  seedSynthetic,
  TEST_USER_PASSWORD,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';

const T0 = new Date('2026-11-06T12:00:00.000Z');
const clock = movableClock(T0);
const minutesAfter = (minutes: number) => new Date(T0.getTime() + minutes * 60 * 1000);
const DAY_MS = 24 * 60 * 60 * 1000;

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let client: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;
let strangerGrant: Awaited<ReturnType<typeof grantAgentSession>>;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  const token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  client = createClient(app, token);
  const seed = await seedSynthetic(testDb);
  [aurora, breeze] = seed.workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
  strangerGrant = await grantAgentSession(testDb.db, { ctx: stranger.ctx, agentActorId: stranger.agentActorId, now: T0 });
});

afterAll(async () => {
  await testDb.dispose();
});

const connectionsUrl = (workspaceId: string) => `/workspaces/${workspaceId}/connections`;
const periodsUrl = (workspaceId: string) => `/workspaces/${workspaceId}/agent-sessions`;
const del = (url: string, key: string): Promise<Response> => client.delete(url, key);

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

let counter = 0;
const nextKey = (label: string) => `${label}-${String((counter += 1))}`;

async function createConnection(workspace: SeededWorkspace, body: Record<string, unknown> = {}) {
  const response = await client.post(connectionsUrl(workspace.id), nextKey('connection'), { name: `Claude Code ${String(counter)}`, scopes: ['tasks:write'], places: [{ kind: 'workspace' }], ...body });
  expect(response.status).toBe(201);
  const parsed = CreateConnectionResponse.parse(await response.json());
  if (parsed.token === undefined) throw new Error('the creation should return the token text');
  return { token: parsed.token, connection: parsed.connection };
}

const patch = (workspace: { workspaceId: string } | { id: string }, connectionId: string, key: string, body: unknown): Promise<Response> =>
  client.patch(`${connectionsUrl('id' in workspace ? workspace.id : workspace.workspaceId)}/${connectionId}`, key, body);

async function agentCreatesTask(connection: ConnectionSummary, listId: string, title: string, at: Date = clock.now()) {
  return core.createTask({ workspaceId: aurora.id, actorId: connection.agent.id, tokenId: connection.id }, { listId, title }, nextKey('agent'), at);
}

async function domainErrorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('the call should have failed');
}

describe('[api:connections] create a connection: the text only once', () => {
  it('[api:connections] creation returns 201 with the psp_ text, Cache-Control: no-store and the summary (own agent, scopes, places with the path, 90 days by default); the text works in the core', async () => {
    clock.set(T0);
    const listId = aurora.lists[0]?.id ?? '';
    const response = await client.post(connectionsUrl(aurora.id), 'connection-once', { name: 'Claude Code on the laptop', scopes: ['tasks:write', 'docs:write'], places: [{ kind: 'list', id: listId }] });

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    const body = CreateConnectionResponse.parse(await response.json());
    expect(body.token).toMatch(MCP_TOKEN_PATTERN);
    expect(body.connection).toMatchObject({
      name: 'Claude Code on the laptop',
      kind: 'token',
      client: null,
      agent: { name: 'Claude Code on the laptop' },
      scopes: ['tasks:write', 'docs:write'],
      places: [{ kind: 'list', id: listId }],
      createdAt: T0.toISOString(),
      lastUsedAt: null,
      expiresAt: new Date(T0.getTime() + 90 * DAY_MS).toISOString(),
      revokedAt: null,
      openPeriod: null,
    });
    expect(body.connection.places[0]?.path.length).toBeGreaterThan(0);
    expect(body.connection.agent.id).not.toBe(aurora.agentActorId);
    expect(await core.authenticateMcpToken(body.token ?? '', T0)).toEqual({ workspaceId: aurora.id, actorId: body.connection.agent.id, connectionId: body.connection.id });
  });

  it('[api:connections] the validity is 30, 90 or 365 days, or none; a place inside another one is dropped; a place that does not exist is 404 with its resource', async () => {
    const yearly = await createConnection(aurora, { expiresInDays: 365 });
    const forever = await createConnection(aurora, { expiresInDays: null, scopes: [] });
    const nested = await createConnection(aurora, { places: [{ kind: 'space', id: aurora.spaceIds[0] }, { kind: 'folder', id: aurora.folderId }] });
    const missing = await client.post(connectionsUrl(aurora.id), nextKey('ghost'), { name: 'Ghost', scopes: [], places: [{ kind: 'list', id: '019a0000-0000-7000-8000-00000000ffff' }] });

    expect(yearly.connection.expiresAt).toBe(new Date(clock.now().getTime() + 365 * DAY_MS).toISOString());
    expect(forever.connection).toMatchObject({ expiresAt: null, scopes: [] });
    expect(nested.connection.places.map((place) => (place.kind === 'workspace' ? place.kind : place.id))).toEqual([aurora.spaceIds[0]]);
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'list' });
  });

  it('[api:connections] repeating the request returns 200 with Idempotency-Replayed and Cache-Control: no-store, the same connection and no token field', async () => {
    const body = { name: 'Connection repeated', scopes: ['tasks:write'], places: [{ kind: 'workspace' }] };
    const first = await client.post(connectionsUrl(aurora.id), 'connection-repeated', body);
    const created = CreateConnectionResponse.parse(await first.json());

    const replay = await client.post(connectionsUrl(aurora.id), 'connection-repeated', body);

    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(replay.headers.get('Cache-Control')).toBe('no-store');
    const text = await replay.text();
    expect(CreateConnectionResponse.parse(JSON.parse(text))).toEqual({ connection: created.connection });
    expect(text).not.toContain('"token":');
    expect(text).not.toContain(created.token ?? 'no-token');
  });

  it('[api:connections] the same key with another request gives 409 idempotency, without creating another connection', async () => {
    await client.post(connectionsUrl(aurora.id), 'connection-diverging', { name: 'One', scopes: [], places: [{ kind: 'workspace' }] });
    const before = (await connectionRows(testDb.db)).length;

    const response = await client.post(connectionsUrl(aurora.id), 'connection-diverging', { name: 'Another', scopes: [], places: [{ kind: 'workspace' }] });

    expect(response.status).toBe(409);
    expect((await errorOf(response)).details).toEqual({ reason: 'idempotency' });
    expect((await connectionRows(testDb.db)).length).toBe(before);
  });

  it('[api:connections] the listing brings the summaries from newest to oldest, without the text and without the hash, and the database only stores the hash', async () => {
    clock.set(minutesAfter(5));
    const { token, connection } = await createConnection(aurora, { name: 'Connection from the listing' });

    const response = await client.get(connectionsUrl(aurora.id));
    const text = await response.text();

    expect(response.status).toBe(200);
    const { items } = ListConnectionsOutput.parse(JSON.parse(text));
    expect(items[0]).toEqual(connection);
    expect(items.map((item) => item.createdAt)).toEqual([...items.map((item) => item.createdAt)].sort().reverse());
    expect(text).not.toContain(token);
    expect(text).not.toContain('"token":');
    expect(text).not.toContain('tokenHash');
    expect(JSON.stringify(await connectionRows(testDb.db))).not.toContain(token);
    expect(ConnectionSummary.parse(await (await client.get(`${connectionsUrl(aurora.id)}/${connection.id}`)).json())).toEqual(connection);
    clock.set(T0);
  });

  it('[api:connections] the response trace_id and the person’s actor are kept in the activity, without the token text', async () => {
    const response = await client.post(connectionsUrl(aurora.id), nextKey('trace'), { name: 'Connection with trace', scopes: [], places: [{ kind: 'workspace' }] });
    const { token } = CreateConnectionResponse.parse(await response.json());

    const last = (await adminActivity(testDb.db, aurora.id)).at(-1);
    expect(last).toMatchObject({ operation: 'create_connection', actorId: aurora.userActorId, itemId: null, traceId: response.headers.get('X-Trace-Id') });
    expect(JSON.stringify(last)).not.toContain(token ?? 'no-token');
  });
});

describe('[api:connections] edit a connection', () => {
  it('[api:connections] PATCH renames the connection and its agent, replaces the scopes and the places, and the next call of the agent already sees it', async () => {
    const [first, second] = aurora.spaceIds;
    const inFirst = aurora.lists.find((list) => list.spaceId === first)?.id ?? '';
    const inSecond = aurora.lists.find((list) => list.spaceId === second)?.id ?? '';
    const { connection } = await createConnection(aurora, { name: 'Before', places: [{ kind: 'space', id: first }] });
    await agentCreatesTask(connection, inFirst, 'Inside the first');

    const response = await patch(aurora, connection.id, 'edit-1', { name: 'After', scopes: ['docs:write'], places: [{ kind: 'space', id: second }] });

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    const edited = ConnectionSummary.parse(await response.json());
    expect(edited).toMatchObject({ id: connection.id, name: 'After', agent: { id: connection.agent.id, name: 'After' }, scopes: ['docs:write'], places: [{ kind: 'space', id: second }] });
    expect(edited.expiresAt).toBe(connection.expiresAt);
    expect(await domainErrorOf(agentCreatesTask(connection, inSecond, 'No permission'))).toEqual({ kind: 'forbidden', scope: 'tasks:write' });
    await patch(aurora, connection.id, 'edit-2', { scopes: ['tasks:write'] });
    expect(await domainErrorOf(agentCreatesTask(connection, inFirst, 'Outside the places'))).toEqual({ kind: 'not_found', resource: 'list' });
    expect((await agentCreatesTask(connection, inSecond, 'In the second')).replayed).toBe(false);

    const replay = await patch(aurora, connection.id, 'edit-1', { name: 'After', scopes: ['docs:write'], places: [{ kind: 'space', id: second }] });
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    const last = (await adminActivity(testDb.db, aurora.id)).filter((entry) => entry.operation === 'update_connection');
    expect(last).toHaveLength(2);
  });

  it('[api:connections] an edit with nothing to change or with a validity gives 422, and a connection that does not exist gives 404', async () => {
    const { connection } = await createConnection(aurora);

    const nothing = await patch(aurora, connection.id, nextKey('nothing'), {});
    const validity = await patch(aurora, connection.id, nextKey('validity'), { expiresInDays: 30 });
    const missing = await patch(aurora, '019a0000-0000-7000-8000-00000000eeee', nextKey('ghost'), { name: 'x' });

    expect([nothing.status, validity.status, missing.status]).toEqual([422, 422, 404]);
    expect((await errorOf(missing)).details).toEqual({ resource: 'connection' });
  });
});

describe('[api:connections] revoke a connection', () => {
  it('[api:connections] DELETE returns 200 with the revoked connection, shows it as revoked in the listing and the token stops authenticating', async () => {
    clock.set(minutesAfter(10));
    const { token, connection } = await createConnection(aurora, { name: 'Connection to revoke' });
    expect(await core.authenticateMcpToken(token, clock.now())).not.toBeNull();

    const response = await del(`${connectionsUrl(aurora.id)}/${connection.id}`, 'revoke-1');

    expect(response.status).toBe(200);
    expect(ConnectionSummary.parse(await response.json()).revokedAt).toBe(minutesAfter(10).toISOString());
    const listed = ListConnectionsOutput.parse(await (await client.get(connectionsUrl(aurora.id))).json()).items.find((item) => item.id === connection.id);
    expect(listed?.revokedAt).toBe(minutesAfter(10).toISOString());
    expect(await core.authenticateMcpToken(token, clock.now())).toBeNull();
    clock.set(T0);
  });

  it('[api:connections] revoking again, with another key, keeps the date of the first revocation; the same key returns Idempotency-Replayed; the activity carries the trace_id', async () => {
    clock.set(minutesAfter(20));
    const { connection } = await createConnection(aurora, { name: 'Connection revoked twice' });
    const first = await del(`${connectionsUrl(aurora.id)}/${connection.id}`, 'revoke-2a');
    clock.set(minutesAfter(30));

    const again = await del(`${connectionsUrl(aurora.id)}/${connection.id}`, 'revoke-2b');
    const replay = await del(`${connectionsUrl(aurora.id)}/${connection.id}`, 'revoke-2a');

    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBeNull();
    expect(ConnectionSummary.parse(await again.json()).revokedAt).toBe(minutesAfter(20).toISOString());
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    const revocations = (await adminActivity(testDb.db, aurora.id)).filter((entry) => entry.operation === 'revoke_connection');
    expect(revocations.map((entry) => entry.traceId)).toContain(first.headers.get('X-Trace-Id'));
    clock.set(T0);
  });
});

describe('[api:connections] the work periods of a connection', () => {
  it('[api:connections] the first write opens a period, the connection shows it open, and 30 minutes without writing close it; the next write opens another, listed first', async () => {
    clock.set(minutesAfter(100));
    const listId = aurora.lists[0]?.id ?? '';
    const { connection } = await createConnection(aurora, { name: 'Connection of the work periods' });
    expect(ListWorkPeriodsOutput.parse(await (await client.get(`${periodsUrl(aurora.id)}?connectionId=${connection.id}`)).json()).items).toEqual([]);

    await agentCreatesTask(connection, listId, 'First write');
    clock.set(minutesAfter(110));
    await agentCreatesTask(connection, listId, 'Second write');
    const open = ConnectionSummary.parse(await (await client.get(`${connectionsUrl(aurora.id)}/${connection.id}`)).json()).openPeriod;
    expect(open).toMatchObject({ startedAt: minutesAfter(100).toISOString(), lastWriteAt: minutesAfter(110).toISOString() });

    clock.set(minutesAfter(140));
    expect(ConnectionSummary.parse(await (await client.get(`${connectionsUrl(aurora.id)}/${connection.id}`)).json()).openPeriod).toBeNull();
    const closed = WorkPeriodOutput.parse(await (await client.get(`${periodsUrl(aurora.id)}/${open?.id ?? ''}`)).json());
    expect(closed).toMatchObject({ state: 'closed', name: 'Connection of the work periods', agent: { id: connection.agent.id }, endedAt: minutesAfter(140).toISOString() });

    await agentCreatesTask(connection, listId, 'After the pause');
    const periods = ListWorkPeriodsOutput.parse(await (await client.get(`${periodsUrl(aurora.id)}?connectionId=${connection.id}`)).json()).items;
    expect(periods.map((period) => period.state)).toEqual(['open', 'closed']);
    expect(periods[1]?.id).toBe(open?.id);
    clock.set(T0);
  });

  it('[api:connections] listing without connectionId is 422, and a connection of another workspace is 404', async () => {
    const without = await client.get(periodsUrl(aurora.id));
    const foreign = await client.get(`${periodsUrl(aurora.id)}?connectionId=${strangerGrant.tokenId}`);

    expect(without.status).toBe(422);
    expect(foreign.status).toBe(404);
    expect((await errorOf(foreign)).details).toEqual({ resource: 'connection' });
  });
});

describe('[api:mcp-token-does-not-open-rest] the connection token does not authenticate any REST route', () => {
  it('[api:mcp-token-does-not-open-rest] with the connection token in Bearer or in the cookie, every protected OpenAPI route gives 401 and nothing is written', async () => {
    const { token, connection } = await createConnection(aurora, { name: 'Connection that does not open REST' });
    expect(await core.authenticateMcpToken(token, clock.now())).toMatchObject({ connectionId: connection.id });
    const before = await adminActivity(testDb.db, aurora.id);
    const ids: Record<string, string> = {
      workspaceId: aurora.id,
      listId: aurora.lists[0]?.id ?? '',
      spaceId: aurora.spaceIds[0],
      folderId: aurora.folderId,
      task: aurora.tasks[0]?.id ?? '',
      connectionId: connection.id,
      requestId: '019a0000-0000-7000-8000-00000000ffe1',
      sessionId: '019a0000-0000-7000-8000-00000000fff1',
      tagId: '019a0000-0000-7000-8000-00000000fff2',
      reminderId: '019a0000-0000-7000-8000-00000000fff3',
      notificationId: '019a0000-0000-7000-8000-00000000fff4',
      commentId: '019a0000-0000-7000-8000-00000000fff5',
      doc: '019a0000-0000-7000-8000-00000000fff6',
      checklistId: '019a0000-0000-7000-8000-00000000fff7',
      itemId: '019a0000-0000-7000-8000-00000000fff8',
      fieldId: '019a0000-0000-7000-8000-00000000fff9',
      linkId: '019a0000-0000-7000-8000-00000000fffa',
      viewId: '019a0000-0000-7000-8000-00000000fffb',
      fileId: '019a0000-0000-7000-8000-00000000fffc',
      attachmentId: '019a0000-0000-7000-8000-00000000fffd',
      ownerId: '019a0000-0000-7000-8000-00000000fffe',
      planId: '019a0000-0000-7000-8000-00000000ff01',
      conversationId: '019a0000-0000-7000-8000-00000000ff02',
      messageId: '019a0000-0000-7000-8000-00000000ff03',
      importId: '019a0000-0000-7000-8000-00000000ff04',
      noteId: '019a0000-0000-7000-8000-00000000ff05',
      candidateId: '019a0000-0000-7000-8000-00000000ff06',
      proposalId: '019a0000-0000-7000-8000-00000000ff07',
      statusId: '019a0000-0000-7000-8000-00000000ff08',
      editId: '019a0000-0000-7000-8000-00000000ff09',
      actionId: '019a0000-0000-7000-8000-00000000ff0a',
      versionId: '019a0000-0000-7000-8000-00000000ff0b',
      operationId: '019a0000-0000-7000-8000-00000000ff0c',
      pullRequestId: '019a0000-0000-7000-8000-00000000ff0d',
      provider: 'anthropic',
    };
    const attempts: string[] = [];

    const paths = z.record(z.string(), z.record(z.string(), z.object({ security: z.unknown().optional() }))).parse(createOpenApiDocument().paths);
    for (const [path, item] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (operation.security === undefined) continue;
        const url = path.replace(/\{(\w+)\}/g, (_, name: string) => {
          const id = ids[name];
          if (id === undefined) throw new Error(`no example id for {${name}} in ids`);
          return id;
        });
        const withBody = method === 'post' || method === 'patch';
        const init = (credential: Record<string, string>): RequestInit => ({
          method: method.toUpperCase(),
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'no-chance', ...credential },
          ...(withBody ? { body: '{}' } : {}),
        });
        const withBearer = await app.request(url, init({ Authorization: `Bearer ${token}` }));
        const withCookie = await app.request(url, init({ Cookie: `physalis_session=${token}`, Origin: ORIGIN }));
        attempts.push(`${method.toUpperCase()} ${path} ${String(withBearer.status)} ${String(withCookie.status)}`);
      }
    }

    expect(attempts.length).toBeGreaterThanOrEqual(20);
    expect(attempts.filter((attempt) => /^(GET \/me|POST \/workspaces\/\{workspaceId\}\/(tasks|spaces|connections)|PATCH \/workspaces\/\{workspaceId\}\/connections\/\{connectionId\}) /.test(attempt))).toHaveLength(5);
    expect(attempts.filter((attempt) => !attempt.endsWith(' 401 401'))).toEqual([]);
    expect(await adminActivity(testDb.db, aurora.id)).toEqual(before);
  });

  it('[api:search-with-excerpt] the connection token still does not open the search route: 401 without excerpt, while the person’s session finds the description', async () => {
    const { token } = await createConnection(aurora, { name: 'Connection that does not search by REST' });
    const url = `/workspaces/${aurora.id}/search/tasks?q=spreadsheet`;

    const withBearer = await app.request(url, { headers: { Authorization: `Bearer ${token}` } });
    const withCookie = await app.request(url, { headers: { Cookie: `physalis_session=${token}` } });
    const person = await app.request(url, { headers: { Authorization: `Bearer ${await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD)}` } });

    expect([withBearer.status, withCookie.status]).toEqual([401, 401]);
    for (const response of [withBearer, withCookie]) expect(JSON.stringify(await response.json())).not.toContain('spreadsheet');
    expect(person.status).toBe(200);
    expect(JSON.stringify(await person.json())).toContain('spreadsheet');
  });

  it('[api:mcp-token-does-not-open-rest] the revoked token and the token with a changed prefix also give 401, and the error does not say which is the reason', async () => {
    const { token, connection } = await createConnection(aurora, { name: 'Connection revoked' });
    await del(`${connectionsUrl(aurora.id)}/${connection.id}`, nextKey('revoke'));

    const revoked = await app.request(connectionsUrl(aurora.id), { headers: { Authorization: `Bearer ${token}` } });
    const garbled = await app.request(connectionsUrl(aurora.id), { headers: { Authorization: `Bearer ${token.replace('psp_', 'xxx_')}` } });

    expect([revoked.status, garbled.status]).toEqual([401, 401]);
    const withoutTrace = async (response: Response) => ({ ...(await errorOf(response)), traceId: '' });
    expect(await withoutTrace(revoked)).toEqual(await withoutTrace(garbled));
  });
});

describe('[api:admin-cross-workspace] administration across workspaces', () => {
  it('[api:admin-cross-workspace] workspace the person is not a member of gives 404 workspace on all connection and period routes, and nothing changes in it', async () => {
    const before = { connections: await connectionRows(testDb.db), activity: await adminActivity(testDb.db, stranger.workspaceId) };
    const base = `/workspaces/${stranger.workspaceId}`;

    const responses = [
      await client.get(`${base}/connections`),
      await client.post(`${base}/connections`, nextKey('foreign'), { name: 'x', scopes: [], places: [{ kind: 'workspace' }] }),
      await client.get(`${base}/connections/${strangerGrant.tokenId}`),
      await patch(stranger.ctx, strangerGrant.tokenId, nextKey('foreign'), { name: 'x' }),
      await del(`${base}/connections/${strangerGrant.tokenId}`, nextKey('foreign')),
      await client.get(`${base}/agent-sessions?connectionId=${strangerGrant.tokenId}`),
      await client.get(`${base}/agent-sessions/${strangerGrant.sessionId}`),
    ];

    for (const response of responses) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    }
    expect({ connections: await connectionRows(testDb.db), activity: await adminActivity(testDb.db, stranger.workspaceId) }).toEqual(before);
  });

  it('[api:admin-cross-workspace] a connection and a period of another workspace, through the person’s workspace, give 404 of the resource and stay intact', async () => {
    const breezeConnection = await createConnection(breeze, { name: 'Connection from Breeze' });

    const revoke = await del(`${connectionsUrl(aurora.id)}/${strangerGrant.tokenId}`, nextKey('crosswise'));
    const revokeSibling = await del(`${connectionsUrl(aurora.id)}/${breezeConnection.connection.id}`, nextKey('crosswise'));
    const edit = await patch(aurora, breezeConnection.connection.id, nextKey('crosswise'), { name: 'Stolen' });
    const read = await client.get(`${periodsUrl(aurora.id)}/${strangerGrant.sessionId}`);

    for (const response of [revoke, revokeSibling, edit]) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'connection' });
    }
    expect(read.status).toBe(404);
    expect((await errorOf(read)).details).toEqual({ resource: 'agent_session' });
    const rows = await connectionRows(testDb.db);
    expect(rows.find((row) => row.id === strangerGrant.tokenId)?.revokedAt).toBeNull();
    expect(rows.find((row) => row.id === breezeConnection.connection.id)).toMatchObject({ revokedAt: null, name: 'Connection from Breeze' });
  });

  it('[api:admin-cross-workspace] the listings of a workspace never bring connections from another one', async () => {
    const items = ListConnectionsOutput.parse(await (await client.get(connectionsUrl(aurora.id))).json()).items;

    expect(items.map((item) => item.id)).not.toContain(strangerGrant.tokenId);
  });

  it('[api:admin-cross-workspace] a space or a list of another workspace as a place gives 404 when creating or editing a connection, without writing anything', async () => {
    const { connection } = await createConnection(aurora, { name: 'Connection without intrusion' });
    const before = { connections: await connectionRows(testDb.db), activity: (await adminActivity(testDb.db, aurora.id)).length };

    const createSpace = await client.post(connectionsUrl(aurora.id), nextKey('crosswise'), { name: 'x', scopes: [], places: [{ kind: 'space', id: stranger.spaceId }] });
    const editList = await patch(aurora, connection.id, nextKey('crosswise'), { places: [{ kind: 'list', id: stranger.listId }] });

    expect([createSpace.status, editList.status]).toEqual([404, 404]);
    expect((await errorOf(createSpace)).details).toEqual({ resource: 'space' });
    expect((await errorOf(editList)).details).toEqual({ resource: 'list' });
    expect({ connections: await connectionRows(testDb.db), activity: (await adminActivity(testDb.db, aurora.id)).length }).toEqual(before);
  });
});
