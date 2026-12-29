import { MCP_TOOL_NAMES } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createAgentActor, grantAgentSession, openTestDb, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, recordingJobQueue, startApi, type RunningApi } from '../../../../test-kit/mcp-kit.ts';
import { installTracing } from '../../../../test-kit/tracing.ts';

const NAVIGATION_TOOLS = ['get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity'] as const;

const clock = movableClock(new Date());
const tracing = installTracing();
const key = () => `telemetry-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
  await tracing.dispose();
});

describe('[api:mcp-navigation-telemetry] spans of the navigation reads', () => {
  it('[api:mcp-navigation-telemetry] the eight tools leave a span with the convention only: no title, name, text, path or id of what they read', async () => {
    const secret = `Secret${randomUUID().slice(0, 8)}`;
    const task = world.tasks.direct[0];
    if (task === undefined) throw new Error('no task');
    const docTitle = `${secret} doc`;
    await core.createDoc(world.fx.ctx, { title: docTitle, location: { kind: 'list', id: world.listInFolder }, contentMd: `${secret} doc text` }, key());
    await core.createTag(world.fx.ctx, { name: `${secret}-tag`, color: 'red' }, key());
    await core.addComment(world.fx.ctx, task.id, { bodyMd: `${secret} remark` }, key());
    const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: `${secret} agent` });
    const grant = await grantAgentSession(testDb.db, {
      ctx: world.fx.ctx,
      agentActorId: agent.id,
      now: clock.now(),
      root: { kind: 'list', id: world.listInFolder },
    });
    const inFolder = world.tasks.inFolder;
    await core.addComment(world.fx.ctx, inFolder.id, { bodyMd: `${secret} remark of the folder` }, key());
    tracing.reset();

    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const replies = [
        await mcp.call('get_session'),
        await mcp.call('list_hierarchy'),
        await mcp.call('list_actors'),
        await mcp.call('list_tags'),
        await mcp.call('get_list', { listId: world.listInFolder }),
        await mcp.call('list_docs'),
        await mcp.call('list_comments', { ref: inFolder.ref }),
        await mcp.call('get_task_activity', { ref: inFolder.ref }),
      ];
      for (const reply of replies) expect(reply.isError).not.toBe(true);
    } finally {
      await mcp.close();
    }

    const spans = tracing.spansNamed('mcp_tool.call');
    expect(spans.map((span) => span.attributes['mcp.tool.name'])).toEqual([...NAVIGATION_TOOLS]);
    expect(NAVIGATION_TOOLS.every((name) => MCP_TOOL_NAMES.includes(name))).toBe(true);
    for (const span of spans) {
      expect(Object.keys(span.attributes).sort()).toEqual(['feature', 'mcp.tool.description_sha256', 'mcp.tool.name', 'session_id', 'workspace_id']);
      expect(span.attributes['feature']).toBe('mcp');
    }
    const everything = [...tracing.spans().map((span) => tracing.exported(span)), api.logs.text()].join('\n');
    for (const content of [
      secret,
      docTitle,
      'doc text',
      'remark',
      'Test space',
      'Releases folder',
      'Folder list',
      'Agenda of the folder',
      'Test person',
      grant.token,
      `Bearer ${grant.token}`,
    ]) {
      expect(everything, content).not.toContain(content);
    }
  });
});
