import type { AgentRootInput } from '@physalis/contracts';
import {
  archiveTask,
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  createTaskViaCore,
  deleteTask,
  domainErrorOf,
  issueConnection,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let stranger: CoreFixture;

const t = { inside: { id: '', ref: '' }, other: { id: '', ref: '' }, outside: { id: '', ref: '' }, local: { id: '', ref: '' }, archived: { id: '', ref: '' }, deleted: { id: '', ref: '' }, foreign: { id: '', ref: '' } };
let otherList = '';

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db, { indexDebounceSeconds: 0 });
  fx = await createCoreFixture(testDb.db, 'Refs workspace');
  stranger = await createCoreFixture(testDb.db, 'Foreign workspace of refs');
  const ws = fx.workspaceId;
  const make = async (listId: string, title: string, owner: CoreFixture = fx) => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: owner.workspaceId, actorId: owner.actorId, listId, title });
    return { id: task.id, ref: task.ref };
  };
  const otherSpace = await createSpace(testDb.db, { workspaceId: ws, name: 'Another space', position: 'a1' });
  otherList = (await createList(testDb.db, { workspaceId: ws, spaceId: otherSpace.id, name: 'Outside list' })).list.id;
  const localSpace = await createSpace(testDb.db, { workspaceId: ws, name: 'Local only', position: 'a2' });
  const localFolder = await createFolder(testDb.db, { workspaceId: ws, spaceId: localSpace.id, name: 'Folder Local only' });
  const localList = (await createList(testDb.db, { workspaceId: ws, spaceId: localSpace.id, folderId: localFolder.id, name: 'Local only list' })).list.id;
  await core.setSpaceAiPolicy(fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, randomUUID());

  t.inside = await make(fx.listId, 'Inside');
  t.other = await make(fx.listId, 'Other');
  t.outside = await make(otherList, 'Outside');
  t.local = await make(localList, 'Local only');
  t.archived = await make(fx.listId, 'Archived one');
  t.deleted = await make(fx.listId, 'Deleted one');
  t.foreign = await make(stranger.listId, 'Unrelated', stranger);
  await archiveTask(testDb.db, t.archived.id);
  await deleteTask(testDb.db, t.deleted.id);
});

afterAll(async () => {
  await testDb.dispose();
});

async function tokenCtx(root: AgentRootInput) {
  const { connection } = await issueConnection(core, fx.ctx, { name: `Refs connection ${randomUUID().slice(0, 6)}`, scopes: [], places: [root] });
  return { workspaceId: fx.workspaceId, actorId: connection.agent.id, tokenId: connection.id };
}

describe('[core:resolve-task-refs] the refs and ids of tasks turned into ids, with the token root', () => {
  it('[core:resolve-task-refs] ids and refs, mixed and repeated, come back as id and ref in the order asked; an empty list is empty', async () => {
    const ctx = await tokenCtx({ kind: 'workspace' });
    expect(await core.resolveTaskRefs(ctx, [t.other.ref, t.inside.id, t.inside.ref])).toEqual([
      { id: t.other.id, ref: t.other.ref },
      { id: t.inside.id, ref: t.inside.ref },
      { id: t.inside.id, ref: t.inside.ref },
    ]);
    expect(await core.resolveTaskRefs(ctx, [])).toEqual([]);
  });

  it('[core:resolve-task-refs] a task that does not exist, is deleted or belongs to another workspace is the task not_found, by id and by ref; a value that is neither is a validation error', async () => {
    const ctx = await tokenCtx({ kind: 'workspace' });
    for (const value of [randomUUID(), 'TASK-999999', t.deleted.id, t.deleted.ref, t.foreign.id]) {
      expect(await domainErrorOf(core.resolveTaskRefs(ctx, [t.inside.ref, value])), value).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await domainErrorOf(core.resolveTaskRefs(ctx, ['DOC-1']))).toEqual({ kind: 'validation', issues: [{ path: ['task'], code: 'invalid_locator' }] });
  });

  it('[core:resolve-task-refs] a task outside the token root is the same not_found as one that does not exist; inside, it resolves', async () => {
    const ctx = await tokenCtx({ kind: 'list', id: fx.listId });
    expect(await domainErrorOf(core.resolveTaskRefs(ctx, [t.outside.ref]))).toEqual(await domainErrorOf(core.resolveTaskRefs(ctx, ['TASK-999999'])));
    expect(await domainErrorOf(core.resolveTaskRefs(ctx, [t.inside.id, t.outside.id]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await core.resolveTaskRefs(ctx, [t.inside.ref])).toEqual([{ id: t.inside.id, ref: t.inside.ref }]);
    const spaceCtx = await tokenCtx({ kind: 'space', id: fx.spaceId });
    expect(await domainErrorOf(core.resolveTaskRefs(spaceCtx, [t.outside.ref]))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:resolve-task-refs] an id in upper case (the TaskId schema keeps it) is the same task, with and without a token; outside the root it is still not_found', async () => {
    const upper = t.inside.id.toUpperCase();
    expect(upper).not.toBe(t.inside.id);
    const ctx = await tokenCtx({ kind: 'list', id: fx.listId });
    expect(await core.resolveTaskRefs(ctx, [upper, t.other.ref])).toEqual([
      { id: t.inside.id, ref: t.inside.ref },
      { id: t.other.id, ref: t.other.ref },
    ]);
    expect(await core.resolveTaskRefs(fx.ctx, [upper])).toEqual([{ id: t.inside.id, ref: t.inside.ref }]);
    expect(await domainErrorOf(core.resolveTaskRefs(ctx, [t.outside.id.toUpperCase()]))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:resolve-task-refs] a task in a "Local only" space and an archived task resolve (the write gives its own refusal)', async () => {
    const ctx = await tokenCtx({ kind: 'workspace' });
    expect(await core.resolveTaskRefs(ctx, [t.local.ref, t.archived.ref])).toEqual([
      { id: t.local.id, ref: t.local.ref },
      { id: t.archived.id, ref: t.archived.ref },
    ]);
  });

  it('[core:resolve-task-refs] without a token (the person) there is no root: every task of the workspace resolves; a token that is not this agent\'s is forbidden', async () => {
    expect(await core.resolveTaskRefs(fx.ctx, [t.outside.ref, t.local.id])).toEqual([
      { id: t.outside.id, ref: t.outside.ref },
      { id: t.local.id, ref: t.local.ref },
    ]);
    const ctx = await tokenCtx({ kind: 'workspace' });
    expect(await domainErrorOf(core.resolveTaskRefs({ ...fx.ctx, tokenId: ctx.tokenId }, [t.inside.ref]))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.resolveTaskRefs({ ...stranger.ctx }, [t.inside.id]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(otherList).not.toBe('');
  });
});
