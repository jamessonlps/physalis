import type { AgentRootInput } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { grantAgentSession, issueConnection, type AgentGrantInput } from './agent-fixtures.ts';
import { createCoreFixture, type CoreFixture } from './core-fixtures.ts';
import { createAgentActor, createFolder, createList, createSpace } from './factories.ts';
import { archiveTask, deleteTask } from './read-fixtures.ts';
import { createTaskViaCore } from './task-factory.ts';
import type { TestDb } from './test-db.ts';

export const KEYWORD = 'Quasar';

export interface WorldTask {
  readonly id: string;
  readonly ref: string;
  readonly listId: string;
}

export interface World {
  readonly fx: CoreFixture;
  readonly space: string;
  readonly folder: string;
  readonly otherSpace: string;
  readonly listDirect: string;
  readonly listInFolder: string;
  readonly listInOtherSpace: string;
  readonly tasks: {
    readonly direct: WorldTask[];
    readonly inFolder: WorldTask;
    readonly inOtherSpace: WorldTask;
    readonly archived: WorldTask;
    readonly deleted: WorldTask;
  };
  readonly stranger: { readonly fx: CoreFixture; readonly task: WorldTask };
}

export async function buildWorld(testDb: TestDb): Promise<World> {
  const db = testDb.db;
  const fx = await createCoreFixture(db, 'Workspace of the MCP');
  const folder = await createFolder(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Releases folder' });
  const inFolder = await createList(db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id, name: 'Folder list' });
  const otherSpace = await createSpace(db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a1' });
  const inOtherSpace = await createList(db, { workspaceId: fx.workspaceId, spaceId: otherSpace.id, name: 'List of the other space' });
  const make = async (listId: string, title: string, extra: { descriptionMd?: string } = {}): Promise<WorldTask> => {
    const task = await createTaskViaCore(db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId, title: `${title} ${KEYWORD}`, ...extra });
    return { id: task.id, ref: task.ref, listId };
  };
  const direct = [await make(fx.listId, 'Script', { descriptionMd: 'Check **the script**.' }), await make(fx.listId, 'Recording'), await make(fx.listId, 'Editing')];
  const tasks = {
    direct,
    inFolder: await make(inFolder.list.id, 'Agenda of the folder'),
    inOtherSpace: await make(inOtherSpace.list.id, 'Account of the other space'),
    archived: await make(fx.listId, 'Archived one'),
    deleted: await make(fx.listId, 'Deleted one'),
  };
  await archiveTask(db, tasks.archived.id);
  await deleteTask(db, tasks.deleted.id);

  const stranger = await createCoreFixture(db, "Someone else's workspace");
  const strangerTask = await createTaskViaCore(db, { workspaceId: stranger.workspaceId, actorId: stranger.actorId, listId: stranger.listId, title: `Secret foreign ${KEYWORD}` });
  return {
    fx,
    space: fx.spaceId,
    folder: folder.id,
    otherSpace: otherSpace.id,
    listDirect: fx.listId,
    listInFolder: inFolder.list.id,
    listInOtherSpace: inOtherSpace.list.id,
    tasks,
    stranger: { fx: stranger, task: { id: strangerTask.id, ref: strangerTask.ref, listId: stranger.listId } },
  };
}

export async function newAgentGrant(testDb: TestDb, world: World, overrides: Partial<Omit<AgentGrantInput, 'ctx' | 'agentActorId'>> = {}, now = new Date()) {
  const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: `Agent ${Math.random().toString(36).slice(2, 8)}` });
  const grant = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now, ...overrides });
  return { agentActorId: agent.id, grant };
}

export async function newReadToken(core: Core, world: World, _testDb: TestDb, root: AgentRootInput | undefined, now = new Date()) {
  const issued = await issueConnection(
    core,
    world.fx.ctx,
    { name: `Reader ${Math.random().toString(36).slice(2, 8)}`, scopes: [], places: [root ?? { kind: 'workspace' }], expiresInDays: null },
    now,
  );
  return { agentActorId: issued.connection.agent.id, token: issued.token };
}
