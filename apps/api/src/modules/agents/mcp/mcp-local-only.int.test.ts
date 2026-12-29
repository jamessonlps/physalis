import { GetItemToolOutput, GetListToolOutput, GetSessionToolOutput, ListCommentsToolOutput, ListDocsToolOutput, ListHierarchyToolOutput, ListTasksToolOutput, SearchToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createAgentActor, createFolder, createList, grantAgentSession, KEYWORD, newAgentGrant, newReadToken, openTestDb, sessionUsage, taskState, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, jsonOf, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

async function withClient<T>(token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(api.mcpUrl, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

const setPolicy = (spaceId: string, aiPolicy: 'allowed' | 'local_only') => core.setSpaceAiPolicy(world.fx.ctx, spaceId, { aiPolicy }, randomUUID());

function shapeOf(reply: Awaited<ReturnType<McpClient['call']>>) {
  const { code, message, details } = errorOf(reply);
  return { code, message, details };
}

describe('`local_only` space and the MCP', () => {
  it('[mcp:local-only-space-hidden] search, get_item, list_tasks and add_comment do not see the `local_only` space (not_found); the other space stays visible and going back to `allowed` restores the visibility', async () => {
    const hidden = world.tasks.inOtherSpace;
    const reader = await newReadToken(core, world, testDb, undefined);
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    const read = async (mcp: McpClient) => ({
      refs: structured(await mcp.call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items.map((item) => item.ref),
      item: await mcp.call('get_item', { ref: hidden.ref }),
      list: await mcp.call('list_tasks', { listId: world.listInOtherSpace }),
    });

    await withClient(reader.token, async (mcp) => {
      const open = await read(mcp);
      expect(open.refs).toContain(hidden.ref);
      expect(structured(open.item, GetItemToolOutput).item.ref).toBe(hidden.ref);
      expect(structured(open.list, ListTasksToolOutput).items.map((task) => task.ref)).toContain(hidden.ref);
    });
    await withClient(grant.token, async (mcp) => {
      expect((await mcp.call('add_comment', { taskId: hidden.id, bodyMd: 'Before hiding', idempotencyKey: 'local-before' })).isError).not.toBe(true);
    });

    await setPolicy(world.otherSpace, 'local_only');

    await withClient(reader.token, async (mcp) => {
      const closed = await read(mcp);
      expect(closed.refs).not.toContain(hidden.ref);
      expect(closed.refs).toEqual(expect.arrayContaining(world.tasks.direct.map((task) => task.ref)));
      expect(errorOf(closed.item)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
      expect(errorOf(closed.list)).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
      expect(shapeOf(closed.item)).toEqual(shapeOf(await mcp.call('get_item', { ref: 'TASK-999999' })));
      expect(shapeOf(closed.list)).toEqual(shapeOf(await mcp.call('list_tasks', { listId: randomUUID() })));
      expect(structured(await mcp.call('get_item', { ref: world.tasks.direct[0]?.ref }), GetItemToolOutput).item.ref).toBe(world.tasks.direct[0]?.ref);
    });
    await withClient(grant.token, async (mcp) => {
      const comment = await mcp.call('add_comment', { taskId: hidden.id, bodyMd: 'After hiding', idempotencyKey: 'local-after' });
      expect(errorOf(comment)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
    });

    const rooted = await newReadToken(core, world, testDb, { kind: 'space', id: world.otherSpace });
    await withClient(rooted.token, async (mcp) => {
      expect(errorOf(await mcp.call('list_tasks', { listId: world.listInOtherSpace })).code).toBe('not_found');
      expect(structured(await mcp.call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items).toEqual([]);
    });

    await setPolicy(world.otherSpace, 'allowed');
    await withClient(reader.token, async (mcp) => {
      const back = await read(mcp);
      expect(back.refs).toContain(hidden.ref);
      expect(structured(back.item, GetItemToolOutput).item.ref).toBe(hidden.ref);
    });
  });

  it('[mcp:local-only-space-hidden] the eight navigation reads do not see the `local_only` space (tree, docs, list, comments and history give not_found or come without it); going back to `allowed` restores the visibility', async () => {
    const hidden = world.tasks.inOtherSpace;
    const doc = (await core.createDoc(world.fx.ctx, { title: `Space doc hidden ${KEYWORD}`, location: { kind: 'list', id: world.listInOtherSpace }, contentMd: 'Text.' }, randomUUID())).response;
    await core.addComment(world.fx.ctx, hidden.id, { bodyMd: 'Comment of the hidden space' }, randomUUID());
    const reader = await newReadToken(core, world, testDb, undefined);
    const treeIds = async (mcp: McpClient) => structured(await mcp.call('list_hierarchy'), ListHierarchyToolOutput).items.map((node) => node.id);
    const docRefs = async (mcp: McpClient) => structured(await mcp.call('list_docs', { limit: 100 }), ListDocsToolOutput).items.map((entry) => entry.ref);

    await withClient(reader.token, async (mcp) => {
      expect(await treeIds(mcp)).toEqual(expect.arrayContaining([world.otherSpace, world.listInOtherSpace]));
      expect(await docRefs(mcp)).toContain(doc.ref);
      expect(structured(await mcp.call('get_list', { listId: world.listInOtherSpace }), GetListToolOutput).list.id).toBe(world.listInOtherSpace);
      expect(structured(await mcp.call('list_comments', { ref: hidden.ref }), ListCommentsToolOutput).items.map((comment) => comment.bodyMd)).toContain('Comment of the hidden space');
      expect((await mcp.call('get_task_activity', { ref: hidden.ref })).isError).not.toBe(true);
      expect((await mcp.call('list_docs', { location: { kind: 'list', id: world.listInOtherSpace } })).isError).not.toBe(true);
    });

    await setPolicy(world.otherSpace, 'local_only');

    await withClient(reader.token, async (mcp) => {
      const tree = await treeIds(mcp);
      for (const id of [world.otherSpace, world.listInOtherSpace]) expect(tree).not.toContain(id);
      expect(tree).toEqual(expect.arrayContaining([world.space, world.listDirect, world.listInFolder]));
      const refs = await docRefs(mcp);
      expect(refs).not.toContain(doc.ref);
      expect(shapeOf(await mcp.call('get_list', { listId: world.listInOtherSpace }))).toEqual(shapeOf(await mcp.call('get_list', { listId: randomUUID() })));
      expect(errorOf(await mcp.call('get_list', { listId: world.listInOtherSpace })).code).toBe('not_found');
      for (const tool of ['list_comments', 'get_task_activity']) {
        expect(shapeOf(await mcp.call(tool, { ref: hidden.ref })), tool).toEqual(shapeOf(await mcp.call(tool, { ref: 'TASK-999999' })));
        expect(errorOf(await mcp.call(tool, { ref: hidden.ref })).code, tool).toBe('not_found');
      }
      for (const kind of ['space', 'list'] as const) {
        const id = kind === 'space' ? world.otherSpace : world.listInOtherSpace;
        expect(shapeOf(await mcp.call('list_docs', { location: { kind, id } })), kind).toEqual(shapeOf(await mcp.call('list_docs', { location: { kind, id: randomUUID() } })));
      }
      expect(structured(await mcp.call('get_list', { listId: world.listInFolder }), GetListToolOutput).list.id).toBe(world.listInFolder);
      expect((await mcp.call('get_session')).isError).not.toBe(true);
    });

    const rooted = await newReadToken(core, world, testDb, { kind: 'space', id: world.otherSpace });
    await withClient(rooted.token, async (mcp) => {
      expect(await treeIds(mcp)).toEqual([]);
      expect(await docRefs(mcp)).toEqual([]);
      expect(structured(await mcp.call('get_session'), GetSessionToolOutput).connection.places).toEqual([{ kind: 'space', id: world.otherSpace, path: [] }]);
    });

    await setPolicy(world.otherSpace, 'allowed');
    await withClient(reader.token, async (mcp) => {
      expect(await treeIds(mcp)).toEqual(expect.arrayContaining([world.otherSpace, world.listInOtherSpace]));
      expect(await docRefs(mcp)).toContain(doc.ref);
    });
    const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent of the navigation readings' });
    const grant = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now: clock.now() });
    await setPolicy(world.otherSpace, 'local_only');
    await withClient(grant.token, async (mcp) => {
      expect(await treeIds(mcp)).not.toContain(world.listInOtherSpace);
    });
    await setPolicy(world.otherSpace, 'allowed');
  });

  it('[mcp:local-only-space-hidden] a connection with a place inside the `local_only` space does not receive the name of the space, the folder or the list: the path comes out empty in get_session and list_hierarchy', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: world.fx.workspaceId, spaceId: world.otherSpace, name: 'Folder of the private diary' });
    const { list } = await createList(testDb.db, { workspaceId: world.fx.workspaceId, spaceId: world.otherSpace, folderId: folder.id, name: 'List of the private diary' });
    await setPolicy(world.otherSpace, 'local_only');
    try {
      for (const root of [
        { kind: 'space', id: world.otherSpace },
        { kind: 'folder', id: folder.id },
        { kind: 'list', id: list.id },
      ] as const) {
        const rooted = await newReadToken(core, world, testDb, root);
        await withClient(rooted.token, async (mcp) => {
          const session = await mcp.call('get_session');
          const tree = await mcp.call('list_hierarchy');

          expect(structured(session, GetSessionToolOutput).connection.places).toEqual([{ ...root, path: [] }]);
          expect(structured(tree, ListHierarchyToolOutput)).toMatchObject({ places: [{ ...root, path: [] }], items: [] });
          for (const reply of [session, tree]) {
            const exposed = jsonOf(reply);
            for (const name of ['Another space', 'Folder of the private diary', 'List of the private diary']) expect(exposed, `${root.kind}: ${name}`).not.toContain(name);
          }
        });
      }
    } finally {
      await setPolicy(world.otherSpace, 'allowed');
    }
  });

  it('[mcp:local-only-space-hidden] the state applies on each call: the policy changes in the middle of the same client’s session', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const target = world.tasks.inFolder;
    await withClient(reader.token, async (mcp) => {
      expect((await mcp.call('get_item', { ref: target.ref })).isError).not.toBe(true);
      await setPolicy(world.space, 'local_only');
      expect(errorOf(await mcp.call('get_item', { ref: target.ref })).code).toBe('not_found');
      expect(errorOf(await mcp.call('list_tasks', { listId: world.listDirect })).code).toBe('not_found');
      await setPolicy(world.space, 'allowed');
      expect((await mcp.call('get_item', { ref: target.ref })).isError).not.toBe(true);
    });
  });

  it('[mcp:local-only-space-no-write] the writes (create, update, rename and move) in the `local_only` space give forbidden and write nothing; the other space stays writable', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const task = world.tasks.direct[1];
    if (task === undefined) throw new Error('no task');
    const before = await taskState(testDb.db, world.fx.workspaceId, task.id);
    await setPolicy(world.space, 'local_only');

    await withClient(grant.token, async (mcp) => {
      const writes = [
        await mcp.call('create_folder', { spaceId: world.space, name: 'Folder forbidden', idempotencyKey: 'no-write-1' }),
        await mcp.call('create_list', { spaceId: world.space, name: 'List forbidden', idempotencyKey: 'no-write-2' }),
        await mcp.call('create_task', { listId: world.listDirect, title: 'Task forbidden', idempotencyKey: 'no-write-3' }),
        await mcp.call('update_task', { taskId: task.id, expectedRevision: before.revision, changes: { priority: 'urgent' }, idempotencyKey: 'no-write-4' }),
        await mcp.call('rename_space', { id: world.space, name: 'Space forbidden', idempotencyKey: 'no-write-r1' }),
        await mcp.call('rename_folder', { id: world.folder, name: 'Folder forbidden', idempotencyKey: 'no-write-r2' }),
        await mcp.call('rename_list', { id: world.listDirect, name: 'List forbidden', idempotencyKey: 'no-write-r3' }),
        await mcp.call('move_list', { id: world.listDirect, spaceId: world.otherSpace, folderId: null, idempotencyKey: 'no-write-m1' }),
        await mcp.call('move_list', { id: world.listInOtherSpace, spaceId: world.space, folderId: null, idempotencyKey: 'no-write-m2' }),
        await mcp.call('move_folder', { id: world.folder, spaceId: world.space, parentFolderId: null, idempotencyKey: 'no-write-m3' }),
        await mcp.call('reorder_space', { id: world.space, idempotencyKey: 'no-write-m4' }),
      ];
      for (const reply of writes) expect(errorOf(reply).code).toBe('forbidden');
      const { used } = await sessionUsage(testDb.db, grant.sessionId);
      expect(Object.values(used).every((count) => count === 0)).toBe(true);
      expect(await taskState(testDb.db, world.fx.workspaceId, task.id)).toEqual(before);

      const open = await mcp.call('create_task', { listId: world.listInOtherSpace, title: 'Task allowed', idempotencyKey: 'no-write-5' });
      expect(open.isError).not.toBe(true);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_task).toBe(1);
    });

    await setPolicy(world.space, 'allowed');
    await withClient(grant.token, async (mcp) => {
      expect((await mcp.call('create_task', { listId: world.listDirect, title: 'Now it can', idempotencyKey: 'no-write-6' })).isError).not.toBe(true);
    });
  });
});
