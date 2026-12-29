import { CreateTaskToolOutput, MCP_TOOL_NAMES } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createTaskViaCore, newAgentGrant, openTestDb, sessionUsage, workspaceSnapshot, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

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

describe('[mcp:one-level-subtask] the MCP create_task has one-level subtasks', () => {
  it('[mcp:one-level-subtask] a parent that is already a subtask gives validation parent_is_subtask, without creating or debiting; a top-level parent creates', async () => {
    const top = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Parent from the agent' });
    const sub = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Subtask', parentTaskId: top.id });
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const before = await workspaceSnapshot(testDb.db, world.fx.workspaceId);

      const refused = await mcp.call('create_task', { listId: world.listDirect, title: 'Grandchild', parentTaskId: sub.id, idempotencyKey: 'grandchild-1' });

      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] } });
      expect(await workspaceSnapshot(testDb.db, world.fx.workspaceId)).toEqual(before);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_task).toBe(0);

      const created = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'Child', parentTaskId: top.id, idempotencyKey: 'child-1' }), CreateTaskToolOutput);
      expect((await core.getTask(world.fx.ctx, created.id)).parentTaskId).toBe(top.id);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:one-level-subtask] the tools list is the contract’s, without moving or reparenting (propose_plan is the only door), and the create_task description cites the rule', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const { tools } = await mcp.client.listTools();

      expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      expect(tools).toHaveLength(MCP_TOOL_NAMES.length);
      const allowed = [
        'set_task_parent',
        'remove_reminder',
        'rename_space',
        'rename_folder',
        'rename_list',
        'rename_doc',
        'archive_doc',
        'delete_doc',
        'restore_doc',
        'restore_doc_from_trash',
        'move_folder',
        'move_list',
        'move_doc',
        'reorder_space',
      ];
      for (const tool of tools.filter((candidate) => !allowed.includes(candidate.name))) expect(tool.name).not.toMatch(/move|delete|rename|reorder|reparent|parent|archive|bulk/);
      expect(tools.find((tool) => tool.name === 'create_task')?.description).toContain('parent_is_subtask');
    } finally {
      await mcp.close();
    }
  });
});
