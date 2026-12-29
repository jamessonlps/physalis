import { ListActorsOutput } from '@physalis/contracts';
import {
  createAgentActor,
  createCoreFixture,
  createUserActor,
  createWorkspace,
  issueConnection,
  openTestDb,
  revokeToken,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { listActors } from './list-actors.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the actors');
  exporter.reset();
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

async function emptyWorkspace(name: string) {
  const workspace = await createWorkspace(testDb.db, { name });
  const { actor } = await createUserActor(testDb.db, { workspaceId: workspace.id, name: 'Zoé' });
  return { workspaceId: workspace.id, ctx: { workspaceId: workspace.id, actorId: actor.id }, selfId: actor.id };
}

describe('[core:workspace-actors] the workspace actors', () => {
  it('[core:workspace-actors] returns the person and the agent of the workspace, each with id, type and name', async () => {
    const result = await listActors(testDb.db, fx.ctx);

    expect(result).toEqual({
      items: [
        { id: fx.actorId, kind: 'user', name: 'Test person' },
        { id: fx.agentActorId, kind: 'agent', name: 'Test agent' },
      ],
    });
    expect(ListActorsOutput.parse(result)).toEqual(result);
  });

  it('[core:workspace-actors] people come before agents, even when the agent\'s name comes first in the alphabet, and each type comes out by name', async () => {
    const { workspaceId, ctx } = await emptyWorkspace('Order of the actors');
    await createAgentActor(testDb.db, { workspaceId, name: 'Alfa' });
    await createAgentActor(testDb.db, { workspaceId, name: 'Delta' });
    await createAgentActor(testDb.db, { workspaceId, name: 'Beta' });
    await createUserActor(testDb.db, { workspaceId, name: 'Yara' });
    await createUserActor(testDb.db, { workspaceId, name: 'Carla' });

    const { items } = await listActors(testDb.db, ctx);

    expect(items.map((actor) => `${actor.kind}:${actor.name}`)).toEqual([
      'user:Carla',
      'user:Yara',
      'user:Zoé',
      'agent:Alfa',
      'agent:Beta',
      'agent:Delta',
    ]);
  });

  it('[core:workspace-actors] equal names break ties by id, always in the same order', async () => {
    const { workspaceId, ctx } = await emptyWorkspace('Tie-break by id');
    const first = await createUserActor(testDb.db, { workspaceId, name: 'Maria' });
    const second = await createUserActor(testDb.db, { workspaceId, name: 'Maria' });
    const third = await createUserActor(testDb.db, { workspaceId, name: 'Maria' });

    const { items } = await listActors(testDb.db, ctx);
    const again = await listActors(testDb.db, ctx);

    const marias = items.filter((actor) => actor.name === 'Maria').map((actor) => actor.id);
    expect(marias).toEqual([first.actor.id, second.actor.id, third.actor.id].sort());
    expect(again).toEqual({ items });
  });

  it('[core:workspace-actors] the agent of a revoked connection stays in the list, because it appears in the history', async () => {
    const core = createCore(testDb.db);
    const { connection } = await issueConnection(core, fx.ctx, { name: 'Importer', scopes: [], places: [{ kind: 'workspace' }] });
    await revokeToken(core, fx.ctx, connection.id);

    const { items } = await listActors(testDb.db, fx.ctx);

    expect(items).toContainEqual({ id: connection.agent.id, kind: 'agent', name: 'Importer' });
    expect(items.map((actor) => actor.name)).toEqual(['Test person', 'Importer', 'Test agent']);
  });

  it('[core:workspace-actors] does not show actors from another workspace, and each workspace sees only its own', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the actors');
    await createAgentActor(testDb.db, { workspaceId: other.workspaceId, name: 'Agent only from the other' });

    const mine = await listActors(testDb.db, fx.ctx);
    const theirs = await listActors(testDb.db, other.ctx);

    expect(mine.items.map((actor) => actor.id)).toEqual([fx.actorId, fx.agentActorId]);
    expect(theirs.items.map((actor) => actor.name)).toEqual(['Test person', 'Agent only from the other', 'Test agent']);
    expect(theirs.items.map((actor) => actor.id)).not.toContain(fx.actorId);
  });

  it('[core:workspace-actors] an actor from another workspace in the context is forbidden: nobody lists actors of a workspace that is not theirs', async () => {
    const other = await createCoreFixture(testDb.db, 'Outside workspace');

    const error = await domainErrorOf(listActors(testDb.db, { workspaceId: fx.workspaceId, actorId: other.actorId }));

    expect(error).toEqual({ kind: 'forbidden' });
  });

  it('[core:workspace-actors] the actors.list span carries workspace, session none and feature, without actor name; the refusal marks only the error type', async () => {
    await listActors(testDb.db, fx.ctx);
    const other = await createCoreFixture(testDb.db, 'Outside workspace of the spans');
    await domainErrorOf(listActors(testDb.db, { workspaceId: fx.workspaceId, actorId: other.actorId }));

    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'actors.list');

    expect(spans.map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'none', feature: 'actors' },
      { workspace_id: fx.workspaceId, session_id: 'none', feature: 'actors', 'error.type': 'DomainFailure' },
    ]);
    for (const span of spans) {
      expect(JSON.stringify({ attributes: span.attributes, events: span.events, status: span.status })).not.toMatch(/Test person|Test agent/);
    }
  });
});
