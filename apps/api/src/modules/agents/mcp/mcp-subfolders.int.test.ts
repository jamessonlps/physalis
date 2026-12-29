import { CreateFolderToolOutput, CreateListToolOutput, CreateTaskToolOutput, FindTasksToolOutput, GetListToolOutput, ListHierarchyToolOutput, SearchToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { createAgentActor, createCoreFixture, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const key = () => `subfolders-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the subfolders in MCP');
});

async function withAgent<T>(root: { kind: 'folder'; id: string } | null, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const agent = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: `Agent ${randomUUID().slice(0, 8)}` });
  const grant = await grantAgentSession(testDb.db, {
    ctx: fx.ctx,
    agentActorId: agent.id,
    now: clock.now(),
    ...(root === null ? {} : { root }),
  });
  const mcp = await connectClient(api.mcpUrl, grant.token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

describe('[api:mcp-subfolders] subfolders over MCP', () => {
  it('[api:mcp-subfolders] the agent creates folders inside folders down to the fourth level; the fifth is folder_too_deep, without writing', async () => {
    await withAgent(null, async (mcp) => {
      let parentFolderId: string | null = null;
      for (const level of [1, 2, 3, 4]) {
        const reply = await mcp.call('create_folder', { spaceId: fx.spaceId, parentFolderId, name: `Level ${String(level)}`, idempotencyKey: key() });
        const created: string = structured(reply, CreateFolderToolOutput).id;
        parentFolderId = created;
      }

      const refused = await mcp.call('create_folder', { spaceId: fx.spaceId, parentFolderId, name: 'Level 5', idempotencyKey: key() });
      expect(refused.isError).toBe(true);
      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentFolderId'], code: 'folder_too_deep' }] } });
      const tree = structured(await mcp.call('list_hierarchy'), ListHierarchyToolOutput);
      expect(tree.items.filter((node) => node.kind === 'folder' && node.name.startsWith('Level')).map((node) => node.name)).toEqual(['Level 1', 'Level 2', 'Level 3', 'Level 4']);
    });
  });

  it('[api:mcp-subfolders] a token on the top folder sees the tree below it depth first and the list path from the root; a sibling stays out', async () => {
    const top = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Clients' }, key())).response.id;
    const middle = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, parentFolderId: top, name: 'Active' }, key())).response.id;
    const sibling = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Sibling' }, key())).response.id;
    const deepList = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: middle, name: 'Deliveries' }, key())).response.id;
    const siblingList = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: sibling, name: 'Standalone' }, key())).response.id;

    await withAgent({ kind: 'folder', id: top }, async (mcp) => {
      const tree = structured(await mcp.call('list_hierarchy'), ListHierarchyToolOutput);
      expect(tree.items.map((node) => [node.kind, node.name, node.kind === 'folder' ? node.parentFolderId : node.kind === 'list' ? node.folderId : null])).toEqual([
        ['folder', 'Clients', null],
        ['folder', 'Active', top],
        ['list', 'Deliveries', middle],
      ]);

      const path = structured(await mcp.call('get_list', { listId: deepList }), GetListToolOutput).path;
      expect(path.folders.map((folder) => folder.name)).toEqual(['Clients', 'Active']);
      expect(jsonOf(await mcp.call('get_list', { listId: deepList }))).toContain('"name":"Clients"');

      expect(errorOf(await mcp.call('get_list', { listId: siblingList }))).toMatchObject({ code: 'not_found' });
      const outside = await mcp.call('create_folder', { spaceId: fx.spaceId, parentFolderId: sibling, name: 'In the sibling', idempotencyKey: key() });
      expect(errorOf(outside)).toMatchObject({ code: 'not_found', details: { resource: 'folder' } });
      const inside = await mcp.call('create_folder', { spaceId: fx.spaceId, parentFolderId: middle, name: 'Acme', idempotencyKey: key() });
      expect(inside.isError).not.toBe(true);
    });
  });

  it('[api:mcp-subfolders] acceptance: the agent rooted on the top folder creates a subfolder and a task in its list; the agent rooted on the sibling sees none of it', async () => {
    const top = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Clients' }, key())).response.id;
    const sibling = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Suppliers' }, key())).response.id;

    const created = await withAgent({ kind: 'folder', id: top }, async (mcp) => {
      const subfolder = structured(await mcp.call('create_folder', { spaceId: fx.spaceId, parentFolderId: top, name: 'Acme', idempotencyKey: key() }), CreateFolderToolOutput).id;
      const list = structured(await mcp.call('create_list', { spaceId: fx.spaceId, folderId: subfolder, name: 'Contracts', idempotencyKey: key() }), CreateListToolOutput).id;
      const task = structured(await mcp.call('create_task', { listId: list, title: 'Renew contract of the quokka', idempotencyKey: key() }), CreateTaskToolOutput);
      expect(structured(await mcp.call('search', { q: 'quokka' }), SearchToolOutput).items.map((item) => item.ref)).toEqual([task.ref]);
      return { subfolder, list, task };
    });

    await withAgent({ kind: 'folder', id: sibling }, async (mcp) => {
      const tree = structured(await mcp.call('list_hierarchy'), ListHierarchyToolOutput);
      const ids = tree.items.map((node) => node.id);
      expect(ids).toContain(sibling);
      expect(ids).not.toContain(created.subfolder);
      expect(ids).not.toContain(created.list);
      expect(ids).not.toContain(top);
      expect(errorOf(await mcp.call('get_list', { listId: created.list }))).toMatchObject({ code: 'not_found' });
      expect(errorOf(await mcp.call('get_item', { ref: created.task.ref }))).toMatchObject({ code: 'not_found' });
      expect(structured(await mcp.call('search', { q: 'quokka' }), SearchToolOutput).items).toEqual([]);
      expect(structured(await mcp.call('find_tasks', {}), FindTasksToolOutput).items.map((item) => item.id)).not.toContain(created.task.id);
      expect(errorOf(await mcp.call('find_tasks', { listIds: [created.list] }))).toMatchObject({ code: 'not_found' });
    });
  });
});
