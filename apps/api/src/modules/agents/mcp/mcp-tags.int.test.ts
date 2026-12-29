import { GetItemToolOutput, ListTasksToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, newReadToken, openTestDb, type TestDb, type World } from '@physalis/testing';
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

const key = () => randomUUID();

describe('[mcp:tags-by-core] list_tasks and get_item with the tags, against the real core', () => {
  it('[mcp:tags-by-core] list_tasks filters by tag and brings each task’s tags; get_item brings the tags in the order they were applied', async () => {
    const [first, second, third] = world.tasks.direct;
    if (first === undefined || second === undefined || third === undefined) throw new Error('world without the tasks');
    const backend = (await core.createTag(world.fx.ctx, { name: 'backend', color: 'blue' }, key())).response;
    const ui = (await core.createTag(world.fx.ctx, { name: 'ui', color: 'pink' }, key())).response;
    await core.setTaskTags(world.fx.ctx, first.id, { tagIds: [ui.id, backend.id] }, key());
    await core.setTaskTags(world.fx.ctx, second.id, { tagIds: [backend.id] }, key());
    const reader = await newReadToken(core, world, testDb, undefined);

    await withClient(reader.token, async (mcp) => {
      const listed = structured(await mcp.call('list_tasks', { listId: world.listDirect }), ListTasksToolOutput);
      const filtered = await mcp.call('list_tasks', { listId: world.listDirect, filters: { tagIds: [ui.id] } });
      const either = structured(await mcp.call('list_tasks', { listId: world.listDirect, filters: { tagIds: [ui.id, backend.id] } }), ListTasksToolOutput);
      const item = await mcp.call('get_item', { ref: first.ref });
      const plain = await mcp.call('get_item', { ref: third.ref });

      expect(listed.items.find((task) => task.ref === first.ref)?.tags).toEqual([ui, backend]);
      expect(listed.items.find((task) => task.ref === third.ref)?.tags).toEqual([]);
      expect(structured(filtered, ListTasksToolOutput).items.map((task) => task.ref)).toEqual([first.ref]);
      expect(structured(filtered, ListTasksToolOutput).total).toBe(1);
      expect(structured(filtered, ListTasksToolOutput).items[0]?.tags.map((tag) => tag.name)).toEqual(['ui', 'backend']);
      expect(either.items.map((task) => task.ref).sort()).toEqual([first.ref, second.ref].sort());
      expect(structured(item, GetItemToolOutput).tags).toEqual([ui, backend]);
      expect(jsonOf(item)).toContain('"tags":[{"id":');
      expect(structured(item, GetItemToolOutput).tags.map((tag) => tag.name)).toEqual(['ui', 'backend']);
      expect(structured(plain, GetItemToolOutput).tags).toEqual([]);
    });
  });

  it('[mcp:tags-by-core] the token root applies: a task outside it is not_found in get_item, and the list outside it too', async () => {
    const outside = world.tasks.inOtherSpace;
    const inside = world.tasks.inFolder;
    const tag = (await core.createTag(world.fx.ctx, { name: 'of the root', color: 'teal' }, key())).response;
    await core.setTaskTags(world.fx.ctx, outside.id, { tagIds: [tag.id] }, key());
    await core.setTaskTags(world.fx.ctx, inside.id, { tagIds: [tag.id] }, key());
    const reader = await newReadToken(core, world, testDb, { kind: 'space', id: world.space });

    await withClient(reader.token, async (mcp) => {
      expect(errorOf(await mcp.call('get_item', { ref: outside.ref }))).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
      expect(structured(await mcp.call('get_item', { ref: inside.ref }), GetItemToolOutput).tags).toEqual([tag]);
      expect(errorOf(await mcp.call('list_tasks', { listId: world.listInOtherSpace, filters: { tagIds: [tag.id] } })).code).toBe('not_found');
    });
  });
});
