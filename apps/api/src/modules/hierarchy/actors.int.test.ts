import { ErrorResponse, ListActorsOutput, LoginResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createAgentActor, createCoreFixture, createUserActor, createWorkspace, openTestDb, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const NOW = new Date('2026-11-09T12:00:00.000Z');
const PASSWORD = 'fixed-password-for-actors-123';
const clock = movableClock(NOW);

let testDb: TestDb;
let app: ContractApp;

beforeAll(async () => {
  testDb = await openTestDb();
  app = createContractApp(createCore(testDb.db), clock);
});

afterAll(async () => {
  await testDb.dispose();
});

const actorsUrl = (workspaceId: string) => `/workspaces/${workspaceId}/actors`;

async function personInNewWorkspace(name: string) {
  const workspace = await createWorkspace(testDb.db, { name });
  const { user, actor } = await createUserActor(testDb.db, { workspaceId: workspace.id, name: 'Person for the test' });
  expect(await createCore(testDb.db).setPassword(user.email, PASSWORD, NOW)).not.toBeNull();
  const api = createClient(app, await loginOverHttp(app, user.email, PASSWORD));
  return { workspaceId: workspace.id, actorId: actor.id, api };
}

describe('[api:real-actors] GET /workspaces/{workspaceId}/actors against real Postgres', () => {
  it('[api:real-actors] lists the person and the agent of the workspace, and only theirs', async () => {
    const mine = await personInNewWorkspace('Workspace of my actors');
    const agent = await createAgentActor(testDb.db, { workspaceId: mine.workspaceId, name: 'My agent' });
    const other = await createCoreFixture(testDb.db, 'Workspace of other actors');
    await createAgentActor(testDb.db, { workspaceId: other.workspaceId, name: 'Agent of the other' });

    const response = await mine.api.get(actorsUrl(mine.workspaceId));

    expect(response.status).toBe(200);
    expect(ListActorsOutput.parse(await response.json()).items).toEqual([
      { id: mine.actorId, kind: 'user', name: 'Person for the test' },
      { id: agent.id, kind: 'agent', name: 'My agent' },
    ]);
  });

  it('[api:real-actors] new actors are ordered: people by name, then agents by name, even if an agent comes before in the alphabet', async () => {
    const mine = await personInNewWorkspace('Workspace of the order');
    await createAgentActor(testDb.db, { workspaceId: mine.workspaceId, name: 'Aaa first in the alphabet' });
    await createAgentActor(testDb.db, { workspaceId: mine.workspaceId, name: 'Bbb agent' });
    await createUserActor(testDb.db, { workspaceId: mine.workspaceId, name: 'Zuleica' });

    const response = await mine.api.get(actorsUrl(mine.workspaceId));

    expect(ListActorsOutput.parse(await response.json()).items.map((actor) => `${actor.kind}:${actor.name}`)).toEqual([
      'user:Person for the test',
      'user:Zuleica',
      'agent:Aaa first in the alphabet',
      'agent:Bbb agent',
    ]);
  });

  it('[api:real-actors] the actor that /me returns for the person is one of the users in the list, with the same name', async () => {
    const mine = await personInNewWorkspace('Workspace of the /me');
    await createAgentActor(testDb.db, { workspaceId: mine.workspaceId, name: 'Agent of /me' });

    const me = LoginResponse.parse(await (await mine.api.get('/me')).json());
    const self = me.workspaces.find((workspace) => workspace.id === mine.workspaceId)?.actor;
    const listed = ListActorsOutput.parse(await (await mine.api.get(actorsUrl(mine.workspaceId))).json());

    expect(self).toEqual({ id: mine.actorId, name: 'Person for the test' });
    expect(listed.items).toContainEqual({ id: self?.id, kind: 'user', name: self?.name });
  });

  it('[api:real-actors] a workspace the person is not a member of returns 404, the same as an unknown id, without leaking an actor name', async () => {
    const mine = await personInNewWorkspace('Workspace of the asker');
    const stranger = await createCoreFixture(testDb.db, "Someone else's workspace");

    const foreign = await mine.api.get(actorsUrl(stranger.workspaceId));
    const missing = await mine.api.get(actorsUrl(randomUUID()));

    expect([foreign.status, missing.status]).toEqual([404, 404]);
    const [first, second] = [ErrorResponse.parse(await foreign.json()), ErrorResponse.parse(await missing.json())];
    expect({ ...first.error, traceId: '' }).toEqual({ ...second.error, traceId: '' });
    expect(JSON.stringify(first)).not.toContain('Test person');
  });

  it('[api:real-actors] without a session returns 401', async () => {
    const mine = await personInNewWorkspace('Workspace without session');

    const response = await app.request(actorsUrl(mine.workspaceId));

    expect(response.status).toBe(401);
    expect(ErrorResponse.parse(await response.json()).error.code).toBe('unauthenticated');
  });
});
