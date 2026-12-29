import { ChangePasswordResponse, ConnectionSummary, CreateConnectionResponse, ErrorResponse, FirstAccessStatus, ListWorkPeriodsOutput, MeResponse } from '@physalis/contracts';
import { createCore, migrateDatabase, type ApiCore } from '@physalis/core';
import { openTestDb, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, JSON_HEADERS, sessionTokenOf } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';
import { rawPost, startApi, type RunningApi } from '../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const secret = () => `Password-${randomBytes(18).toString('base64url')}`;

let seeded: TestDb;
let core: ApiCore;
let api: RunningApi;
const empties: TestDb[] = [];

beforeAll(async () => {
  seeded = await openTestDb();
  core = createCore(seeded.db);
  api = await startApi(core, clock);
});

afterAll(async () => {
  await api.close();
  await seeded.dispose();
  await Promise.all(empties.map((testDb) => testDb.dispose()));
});

const url = (path: string) => `http://127.0.0.1:${String(api.port)}${path}`;
const cookieOf = (token: string) => `physalis_session=${token}`;

async function signIn(email: string, password: string): Promise<string> {
  const response = await fetch(url('/auth/login'), { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password }) });
  expect(response.status).toBe(200);
  return sessionTokenOf(response);
}

function asPerson(token: string, method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { ...JSON_HEADERS, Origin: ORIGIN, Cookie: cookieOf(token), 'Idempotency-Key': randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

describe('[api:password-change-http] the password change over HTTP', () => {
  it('[api:password-change-http] keeps the request’s cookie; the parallel session returns 401, the revoked MCP token returns 401 on /mcp, and the agent session shows as ended', async () => {
    const email = `swap-${randomUUID()}@example.test`;
    const password = secret();
    const account = await core.createAccount({ email, displayName: 'Person of the exchange', workspaceName: 'Home of the exchange', password });
    const current = await signIn(email, password);
    const parallel = await signIn(email, password);
    const workspace = account.workspaceId;

    const issued = await fetch(
      url(`/workspaces/${workspace}/connections`),
      asPerson(current, 'POST', { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }),
    );
    expect(issued.status).toBe(201);
    const { token: mcpToken, connection: summary } = CreateConnectionResponse.parse(await issued.json());
    const person = { workspaceId: workspace, actorId: account.actorId };
    const spaceId = (await core.createSpace(person, { name: 'Space of the exchange' }, randomUUID())).response.id;
    const listId = (await core.createList(person, { spaceId, name: 'List of the exchange' }, randomUUID())).response.id;
    await core.createTask({ workspaceId: workspace, actorId: summary.agent.id, tokenId: summary.id }, { listId, title: 'Write of the exchange' }, randomUUID());
    const bearer = { Authorization: `Bearer ${mcpToken ?? ''}` };
    expect((await rawPost(api.port, { headers: bearer })).status).toBe(200);

    const changed = await fetch(url('/auth/password'), asPerson(current, 'POST', { currentPassword: password, newPassword: secret() }));

    expect(changed.status).toBe(200);
    expect(ChangePasswordResponse.parse(await changed.json())).toEqual({ revoked: { sessions: 1, mcpTokens: 1, agentSessions: 1 } });
    expect((await fetch(url('/me'), { headers: { Cookie: cookieOf(current) } })).status).toBe(200);
    expect((await fetch(url('/me'), { headers: { Cookie: cookieOf(parallel) } })).status).toBe(401);
    expect((await rawPost(api.port, { headers: bearer })).status).toBe(401);
    const after = await fetch(url(`/workspaces/${workspace}/agent-sessions?connectionId=${summary.id}`), { headers: { Cookie: cookieOf(current) } });
    expect(ListWorkPeriodsOutput.parse(await after.json()).items.map((period) => period.state)).toEqual(['closed']);
    const connection = await fetch(url(`/workspaces/${workspace}/connections/${summary.id}`), { headers: { Cookie: cookieOf(current) } });
    expect(ConnectionSummary.parse(await connection.json()).revokedAt).not.toBeNull();
  });

  it('[api:password-change-http] wrong current password is 422 (the session continues) and PATCH /me changes the email with the right password', async () => {
    const email = `profile-${randomUUID()}@example.test`;
    const password = secret();
    await core.createAccount({ email, displayName: 'Person of the profile', workspaceName: 'Home of the profile', password });
    const session = await signIn(email, password);

    const wrong = await fetch(url('/auth/password'), asPerson(session, 'POST', { currentPassword: 'not-the-password', newPassword: secret() }));
    const nextEmail = `new-${randomUUID()}@example.test`;
    const patched = await fetch(url('/me'), asPerson(session, 'PATCH', { email: nextEmail, timezone: 'UTC', name: 'New name', currentPassword: password }));

    expect(wrong.status).toBe(422);
    expect(ErrorResponse.parse(await wrong.json()).error.details).toEqual({ issues: [{ path: ['currentPassword'], code: 'invalid_current_password' }] });
    expect(patched.status).toBe(200);
    const me = MeResponse.parse(await patched.json());
    expect(me.user).toMatchObject({ email: nextEmail, timezone: 'UTC' });
    expect(me.workspaces[0]?.actor?.name).toBe('New name');
    expect(MeResponse.parse(await (await fetch(url('/me'), { headers: { Cookie: cookieOf(session) } })).json()).user.email).toBe(nextEmail);
  });
});

describe('[api:first-access-http] first access over HTTP', () => {
  it('[api:first-access-http] on an empty database it creates the account; the cookie opens /me with the given timezone, and the second call returns 404', async () => {
    const empty = await openTestDb({ template: 'template0' });
    empties.push(empty);
    await migrateDatabase(empty.connectionString);
    const app = createContractApp(createCore(empty.db), clock);
    const body = { name: 'Ana Lima', email: `ana-${randomUUID()}@example.test`, password: secret(), workspaceName: 'Home', timezone: 'Europe/Lisbon' };
    const post = (payload: unknown) => app.request('/auth/first-access', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify(payload) });

    expect(FirstAccessStatus.parse(await (await app.request('/auth/first-access')).json())).toEqual({ open: true });
    const created = await post(body);

    expect(created.status).toBe(201);
    const token = sessionTokenOf(created);
    const me = await app.request('/me', { headers: { Cookie: cookieOf(token) } });
    expect(MeResponse.parse(await me.json())).toMatchObject({ user: { email: body.email, timezone: 'Europe/Lisbon' }, workspaces: [{ name: 'Home', actor: { name: 'Ana Lima' } }] });
    const again = await post({ ...body, email: `another-${randomUUID()}@example.test` });
    expect(again.status).toBe(404);
    expect(ErrorResponse.parse(await again.json()).error).toMatchObject({ code: 'not_found', message: 'First access was already done.' });
    expect(again.headers.getSetCookie()).toEqual([]);
    expect(FirstAccessStatus.parse(await (await app.request('/auth/first-access')).json())).toEqual({ open: false });
  });

  it('[api:first-access-http] with the seed (a user already exists) it is closed from the start', async () => {
    const closed = await fetch(url('/auth/first-access'));
    const attempt = await fetch(url('/auth/first-access'), {
      method: 'POST',
      headers: { ...JSON_HEADERS, Origin: ORIGIN },
      body: JSON.stringify({ name: 'Intruder', email: `intruder-${randomUUID()}@example.test`, password: secret(), workspaceName: 'Intrusion', timezone: 'UTC' }),
    });

    expect(FirstAccessStatus.parse(await closed.json())).toEqual({ open: false });
    expect(attempt.status).toBe(404);
  });
});
