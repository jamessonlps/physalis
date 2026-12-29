import {
  AgentSetTaskTagsResponse,
  SetTaskFieldsToolOutput,
  SetTaskParentToolOutput,
  SetTaskTagsToolOutput,
  UpdateChecklistToolOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createField, createTaskViaCore, newAgentGrant, openTestDb, sessionUsage, type TestDb, type World } from '@physalis/testing';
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

describe('[mcp:extended-edit-http] content editing through the MCP client', () => {
  it('[mcp:extended-edit-http] tags, fields, checklist and parent: each call raises the revision, spends the update_task quota and the get_item shows the ids for the next one', async () => {
    const target = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Target' });
    const mother = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Parent' });
    const text = await createField(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Client', type: 'text', listIds: [world.listDirect] });
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const tools = (await mcp.client.listTools()).tools.map((tool) => tool.name);
      expect(tools.slice(17, 21)).toEqual(['set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent']);

      const tagged = structured(await mcp.call('set_task_tags', { ref: target.ref, expectedRevision: 1, add: ['Urgent'], idempotencyKey: 'http-1' }), SetTaskTagsToolOutput);
      expect(tagged).toMatchObject({ revision: 2, replayed: false });
      expect(AgentSetTaskTagsResponse.parse({ id: tagged.id, ref: tagged.ref, revision: tagged.revision, tags: tagged.tags }).tags).toMatchObject([{ name: 'Urgent', color: 'gray' }]);

      const filled = structured(
        await mcp.call('set_task_fields', { ref: target.ref, expectedRevision: 2, values: [{ fieldId: text.field.id, value: 'Acme' }], idempotencyKey: 'http-2' }),
        SetTaskFieldsToolOutput,
      );
      expect(filled).toMatchObject({ revision: 3, fields: { [text.field.id]: 'Acme' } });

      const listed = structured(
        await mcp.call('update_checklist', {
          ref: target.ref,
          expectedRevision: 3,
          ops: [{ op: 'create_checklist', name: 'Plan' }, { op: 'add_item', checklistName: 'Plan', text: 'First' }],
          idempotencyKey: 'http-3',
        }),
        UpdateChecklistToolOutput,
      );
      expect(listed.revision).toBe(4);
      const item = listed.results[1];

      const read = await mcp.call('get_item', { ref: target.ref });
      const body = JSON.stringify(read.structuredContent);
      expect(body).toContain(item?.itemId ?? 'no-item');
      expect(body).toContain(text.field.id);
      expect(body).toContain('"fields":[{');

      const checked = structured(
        await mcp.call('update_checklist', { ref: target.ref, expectedRevision: 4, ops: [{ op: 'set_item_checked', itemId: item?.itemId, checked: true }], idempotencyKey: 'http-4' }),
        UpdateChecklistToolOutput,
      );
      expect(checked.revision).toBe(5);

      const parent = structured(await mcp.call('set_task_parent', { ref: target.ref, expectedRevision: 5, parentRef: mother.ref, idempotencyKey: 'http-5' }), SetTaskParentToolOutput);
      expect(parent).toMatchObject({ revision: 6, parentRef: mother.ref });
      expect((await core.getTask(world.fx.ctx, target.id)).parentTaskId).toBe(mother.id);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(5);

      const stale = await mcp.call('set_task_tags', { ref: target.ref, expectedRevision: 2, add: ['Old'], idempotencyKey: 'http-6' });
      expect(errorOf(stale)).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(5);
    } finally {
      await mcp.close();
    }
  });

  it('[mcp:extended-edit-http] the parent from another list brings the sentence "to move between lists, use propose_plan" and writes nothing', async () => {
    const target = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listDirect, title: 'Target' });
    const stranger = await createTaskViaCore(testDb.db, { ...world.fx.ctx, listId: world.listInFolder, title: 'In another list' });
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const refused = await mcp.call('set_task_parent', { ref: target.ref, expectedRevision: 1, parentRef: stranger.ref, idempotencyKey: 'http-7' });

      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] } });
      expect(errorOf(refused).message).toContain('to move between lists, use propose_plan');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(0);
    } finally {
      await mcp.close();
    }
  });
});
