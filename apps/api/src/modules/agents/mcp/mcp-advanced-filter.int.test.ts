import { ListTasksToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createTaskViaCore, newReadToken, openTestDb, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type McpClient, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const TODAY = '2026-11-18';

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

let counter = 0;
const cond = (field: string, operator: string, value: unknown = null) => {
  counter += 1;
  return { kind: 'condition', id: `c${String(counter)}`, field, operator, value };
};
const group = (combinator: 'and' | 'or', ...children: unknown[]) => {
  counter += 1;
  return { kind: 'group', id: `g${String(counter)}`, combinator, children };
};

describe('[mcp:filter-by-real-core] list_tasks with the advanced filter, against the real core', () => {
  it('[mcp:filter-by-real-core] filters.filter and today: result, total, cursor tied to the filter and today_required', async () => {
    const make = (title: string, extra: Record<string, unknown>) =>
      createTaskViaCore(testDb.db, { workspaceId: world.fx.workspaceId, actorId: world.fx.actorId, listId: world.listDirect, title, ...extra });
    for (let index = 1; index <= 4; index += 1) await make(`Filter MCP ${String(index)}`, { priority: 'urgent', dueDate: `2026-11-0${String(index)}` });
    await make('Filter MCP future', { priority: 'urgent', dueDate: '2026-12-31' });
    await make('Filter MCP normal', { priority: 'normal', dueDate: '2026-11-02' });
    const reader = await newReadToken(core, world, testDb, undefined);
    const filter = group('and', cond('title', 'contains', 'filter mcp'), cond('priority', 'in', ['urgent']), cond('due', 'overdue'));

    await withClient(reader.token, async (mcp) => {
      const first = structured(await mcp.call('list_tasks', { listId: world.listDirect, today: TODAY, filters: { filter }, limit: 3 }), ListTasksToolOutput);
      expect(first.total).toBe(4);
      expect(first.items).toHaveLength(3);
      expect(first.nextCursor).not.toBeNull();
      const second = structured(
        await mcp.call('list_tasks', { listId: world.listDirect, today: TODAY, filters: { filter }, limit: 3, cursor: first.nextCursor }),
        ListTasksToolOutput,
      );
      expect([...first.items, ...second.items].map((item) => item.title).sort()).toEqual(['Filter MCP 1', 'Filter MCP 2', 'Filter MCP 3', 'Filter MCP 4']);
      expect(second.nextCursor).toBeNull();

      const otherFilter = group('and', cond('title', 'contains', 'filter mcp'));
      const mismatch = await mcp.call('list_tasks', { listId: world.listDirect, today: TODAY, filters: { filter: otherFilter }, limit: 3, cursor: first.nextCursor });
      expect(errorOf(mismatch)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] } });
      const otherDay = await mcp.call('list_tasks', { listId: world.listDirect, today: '2026-11-19', filters: { filter }, limit: 3, cursor: first.nextCursor });
      expect(errorOf(otherDay)).toMatchObject({ code: 'validation' });

      const missing = await mcp.call('list_tasks', { listId: world.listDirect, filters: { filter } });
      expect(errorOf(missing)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['today'], code: 'today_required' }] } });
      const later = structured(await mcp.call('list_tasks', { listId: world.listDirect, today: '2099-01-01', filters: { filter } }), ListTasksToolOutput);
      expect(later.total).toBe(5);
      const combined = structured(
        await mcp.call('list_tasks', { listId: world.listDirect, today: TODAY, filters: { filter, priorities: ['normal'] } }),
        ListTasksToolOutput,
      );
      expect(combined.total).toBe(0);
    });
  });

  it('[mcp:filter-by-real-core] the token root and the list from another workspace keep applying with the filter, and ids from another workspace do not leak', async () => {
    const filter = group('and', cond('priority', 'in', ['urgent', 'none']));
    const rooted = await newReadToken(core, world, testDb, { kind: 'space', id: world.space });
    const unrooted = await newReadToken(core, world, testDb, undefined);

    await withClient(rooted.token, async (mcp) => {
      expect(errorOf(await mcp.call('list_tasks', { listId: world.listInOtherSpace, filters: { filter } })).code).toBe('not_found');
      expect(structured(await mcp.call('list_tasks', { listId: world.listInFolder, filters: { filter } }), ListTasksToolOutput).total).toBeGreaterThan(0);
    });
    await withClient(unrooted.token, async (mcp) => {
      expect(errorOf(await mcp.call('list_tasks', { listId: world.stranger.task.listId, filters: { filter } })).code).toBe('not_found');
      const foreign = group('and', cond('status', 'in', [world.stranger.fx.statusIds.notStarted]), cond('assignee', 'in', [world.stranger.fx.actorId]));
      const none = structured(await mcp.call('list_tasks', { listId: world.listDirect, filters: { filter: foreign, showClosed: true } }), ListTasksToolOutput);
      expect(none.total).toBe(0);
      const negated = group('and', cond('status', 'not-in', [world.stranger.fx.statusIds.notStarted]));
      const all = structured(await mcp.call('list_tasks', { listId: world.listDirect, filters: { filter: negated } }), ListTasksToolOutput);
      const plain = structured(await mcp.call('list_tasks', { listId: world.listDirect }), ListTasksToolOutput);
      expect(all.total).toBe(plain.total);
      expect(JSON.stringify(all)).not.toContain('Secret foreign');
    });
  });
});
