import { actors } from '@physalis/db';
import { createAgentActor, createCoreFixture, createUserActor, createWorkspace, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listMcpActors } from './list-mcp-actors.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the actors of the MCP');
});

describe('[core:mcp-actors-read] listMcpActors', () => {
  it('[core:mcp-actors-read] people, then agents, then the system actor, each group by name and id, with the kind in the vocabulary of the MCP', async () => {
    await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Ana' });
    await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent Beta' });
    await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Agent Alpha' });
    await testDb.db.insert(actors).values({ workspaceId: fx.workspaceId, kind: 'agent', name: 'Brain', systemKey: 'brain' });

    const result = await listMcpActors(testDb.db, fx.ctx);

    expect(result.map(({ name, kind }) => [name, kind])).toEqual([
      ['Ana', 'person'],
      ['Test person', 'person'],
      ['Agent Alpha', 'agent'],
      ['Agent Beta', 'agent'],
      ['Test agent', 'agent'],
      ['Brain', 'system'],
    ]);
    for (const actor of result) expect(Object.keys(actor).sort()).toEqual(['id', 'kind', 'name']);
  });

  it('[core:mcp-actors-read] never shows an actor of another workspace, and nothing about the login of the people', async () => {
    const other = await createWorkspace(testDb.db, { name: 'Another workspace of the actors' });
    await createUserActor(testDb.db, { workspaceId: other.id, name: 'Person from outside' });

    const result = await listMcpActors(testDb.db, fx.ctx);

    expect(result.map((actor) => actor.name)).not.toContain('Person from outside');
    expect(JSON.stringify(result)).not.toMatch(/@|password|email/i);
  });

  it('[core:mcp-actors-read] an actor that is not of the workspace is refused', async () => {
    const stranger = await createCoreFixture(testDb.db, 'Foreign workspace of the actors');

    const refusal = await listMcpActors(testDb.db, { workspaceId: fx.workspaceId, actorId: stranger.actorId }).then(
      () => null,
      (error: unknown) => (error instanceof DomainFailure ? error.error : error),
    );

    expect(refusal).toEqual({ kind: 'forbidden' });
  });
});
