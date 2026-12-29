import {
  GetContextToolOutput,
  GetItemDocResult,
  GetItemToolOutput,
  GetTaskActivityToolOutput,
  LinkDocToolOutput,
  LinkTasksToolOutput,
  ListReferencesToolOutput,
  UnlinkDocToolOutput,
  type ItemReference,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createSpace, createList, endSession, newAgentGrant, openTestDb, sessionUsage, taskState, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const key = () => `link-doc-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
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

const newTask = async (title: string, listId = world.listDirect) => (await core.createTask(world.fx.ctx, { listId, title }, key())).response;
const newDoc = async (title: string, location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'list', id: world.listDirect }) =>
  (await core.createDoc(world.fx.ctx, { title, location, contentMd: 'Text.' }, key())).response;
const personLink = async (taskId: string, docId: string) => (await core.createTaskDocLink(world.fx.ctx, taskId, { docId }, key())).response;
const refsOf = (items: readonly ItemReference[]) => items.map((reference) => reference.item.ref);
const mention = async (fromId: string, toId: string) => {
  await testDb.db.$client.query(
    `INSERT INTO links (workspace_id, from_item_id, to_item_id, kind, category, transform_version, trace_id, source_revision) VALUES ($1, $2, $3, 'mentions', 'extracted', '1', $4, 1)`,
    [world.fx.workspaceId, fromId, toId, 'a'.repeat(32)],
  );
};

function textEqualsStructured(reply: ToolReply): void {
  expect(reply.content).toEqual([{ type: 'text', text: JSON.stringify(reply.structuredContent) }]);
}

describe('[api:mcp-doc-links-http] the link between a task and a doc over MCP', () => {
  it('[api:mcp-doc-links-http] links, reads both sides, lists the references by cursor, sees the link in the context and in the history, and unlinks, with the quota and the trace_id', async () => {
    const task = await newTask('Task linked by the agent');
    const linkedDoc = await newDoc('Agent plan');
    const citedDoc = await newDoc('Cited doc');
    const citingTask = await newTask('Task that cites the doc');
    await mention(task.id, citedDoc.id);
    await mention(citingTask.id, linkedDoc.id);
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(grant.token, async (mcp) => {
      const linked = await mcp.call('link_doc', { ref: task.ref, doc: linkedDoc.ref, idempotencyKey: 'ld-1' });
      const link = structured(linked, LinkDocToolOutput);
      textEqualsStructured(linked);
      expect(link).toMatchObject({ id: task.id, ref: task.ref, replayed: false, link: { doc: { kind: 'doc', id: linkedDoc.id, ref: linkedDoc.ref, title: 'Agent plan' } } });
      expect(link.trace_id).toMatch(/^[0-9a-f]{32}$/);
      expect(structured(await mcp.call('link_doc', { ref: task.ref, doc: linkedDoc.ref, idempotencyKey: 'ld-1' }), LinkDocToolOutput)).toMatchObject({ replayed: true, link: { id: link.link.id } });
      expect(errorOf(await mcp.call('link_doc', { ref: task.id, doc: linkedDoc.id, idempotencyKey: 'ld-2' }))).toMatchObject({ code: 'validation', details: { issues: [{ path: ['docId'], code: 'already_linked' }] } });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(1);

      const taskItem = structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput);
      expect(taskItem.docs).toMatchObject({ total: 2 });
      expect(taskItem.docs.items.map((reference) => [reference.item.ref, reference.origins, reference.linkId])).toEqual([
        [linkedDoc.ref, ['linked'], link.link.id],
        [citedDoc.ref, ['mentions'], null],
      ]);
      expect(taskItem.links.items).toEqual([]);
      const docItem = structured(await mcp.call('get_item', { ref: linkedDoc.ref }), GetItemDocResult);
      expect(docItem.doc.references.total).toBe(2);
      expect(docItem.doc.references.items.map((reference) => [reference.item.ref, reference.origins, reference.linkId])).toEqual([
        [task.ref, ['linked'], link.link.id],
        [citingTask.ref, ['mentioned_by'], null],
      ]);

      const first = structured(await mcp.call('list_references', { ref: task.ref, limit: 1 }), ListReferencesToolOutput);
      expect(first).toMatchObject({ itemId: task.id, total: 2 });
      expect(first.nextCursor).not.toBeNull();
      const second = structured(await mcp.call('list_references', { ref: task.ref, limit: 1, cursor: first.nextCursor ?? '' }), ListReferencesToolOutput);
      expect(second.nextCursor).toBeNull();
      expect([...refsOf(first.items), ...refsOf(second.items)]).toEqual(refsOf(taskItem.docs.items));
      expect(refsOf(structured(await mcp.call('list_references', { ref: linkedDoc.id, kind: 'task' }), ListReferencesToolOutput).items)).toEqual([task.ref, citingTask.ref]);
      expect(structured(await mcp.call('list_references', { ref: linkedDoc.ref, kind: 'doc' }), ListReferencesToolOutput)).toMatchObject({ items: [], total: 0 });

      const context = structured(await mcp.call('get_context', { ref: task.ref }), GetContextToolOutput);
      expect(context.neighbors.map((neighbor) => [neighbor.node.ref, neighbor.relation, neighbor.category])).toEqual(expect.arrayContaining([[linkedDoc.ref, 'related', 'manual']]));

      const history = structured(await mcp.call('get_task_activity', { ref: task.ref }), GetTaskActivityToolOutput);
      expect(history.items.filter((entry) => entry.detail?.kind === 'link').map((entry) => [entry.operation, entry.detail])).toEqual([['add_link', { kind: 'link', relation: 'related', ref: linkedDoc.ref }]]);

      const other = await newTask('Another task');
      const between = structured(await mcp.call('link_tasks', { ref: task.ref, otherRef: other.ref, kind: 'related', idempotencyKey: 'ld-3' }), LinkTasksToolOutput);
      expect(errorOf(await mcp.call('unlink_doc', { ref: task.ref, linkId: between.link.id, idempotencyKey: 'ld-4' }))).toMatchObject({ code: 'not_found', details: { resource: 'link' } });
      expect(errorOf(await mcp.call('unlink_tasks', { ref: task.ref, linkId: link.link.id, idempotencyKey: 'ld-5' }))).toMatchObject({ code: 'not_found', details: { resource: 'link' } });
      const removed = await mcp.call('unlink_doc', { ref: task.ref, linkId: link.link.id, idempotencyKey: 'ld-6' });
      textEqualsStructured(removed);
      expect(structured(removed, UnlinkDocToolOutput)).toMatchObject({ id: task.id, ref: task.ref, linkId: link.link.id, replayed: false });
      expect(structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput).docs.items.map((reference) => reference.item.ref)).toEqual([citedDoc.ref]);
      expect((await core.listTaskLinks(world.fx.ctx, task.id)).items.map((item) => item.task.ref)).toEqual([other.ref]);
      expect((await taskState(testDb.db, world.fx.workspaceId, task.id)).revision).toBe(1);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(3);
    });
  });

  it('[api:mcp-doc-links-http] the other end outside the token root or in a "Local only" space disappears from the references, the total, the page and the cursor, and a center out of reach is not_found', async () => {
    const task = await newTask('Task with many docs');
    const visible = [await newDoc('Visible 1'), await newDoc('Visible 2'), await newDoc('Visible 3')];
    for (const doc of visible) await personLink(task.id, doc.id);
    const outside = await newDoc('Outside the root', { kind: 'list', id: world.listInOtherSpace });
    const localSpace = await createSpace(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Personal local only' });
    const localList = (await createList(testDb.db, { workspaceId: world.fx.workspaceId, spaceId: localSpace.id })).list.id;
    const hidden = await newDoc('Local only', { kind: 'list', id: localList });
    const hiddenTask = await newTask('Task local only', localList);
    await personLink(task.id, outside.id);
    await personLink(task.id, hidden.id);
    await mention(hiddenTask.id, task.id);
    await core.setSpaceAiPolicy(world.fx.ctx, localSpace.id, { aiPolicy: 'local_only' }, key());
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'space', id: world.space } });

    await withClient(grant.token, async (mcp) => {
      const everything: ItemReference[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = structured(await mcp.call('list_references', { ref: task.ref, limit: 2, ...(cursor === undefined ? {} : { cursor }) }), ListReferencesToolOutput);
        expect(page.total).toBe(3);
        if (page.nextCursor !== null) expect(page.items).toHaveLength(2);
        everything.push(...page.items);
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined && pages < 5);
      expect(pages).toBe(2);
      expect(new Set(refsOf(everything))).toEqual(new Set(visible.map((doc) => doc.ref)));

      const item = structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput);
      expect(item.docs.total).toBe(3);
      expect(JSON.stringify(item)).not.toContain(outside.ref);
      expect(JSON.stringify(item)).not.toContain(hidden.ref);
      expect(JSON.stringify(item)).not.toContain(hiddenTask.ref);

      for (const center of [outside, hidden]) {
        for (const ref of [center.ref, center.id]) {
          expect(errorOf(await mcp.call('list_references', { ref })), ref).toMatchObject({ code: 'not_found' });
        }
        expect(errorOf(await mcp.call('get_item', { ref: center.ref }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
      }
      const history = structured(await mcp.call('get_task_activity', { ref: task.ref }), GetTaskActivityToolOutput);
      expect(JSON.stringify(history)).not.toContain(outside.ref);
      expect(JSON.stringify(history)).not.toContain(hidden.ref);
      const named = history.items.flatMap((entry) => (entry.detail?.kind === 'link' ? [entry.detail.ref] : []));
      expect(named.filter((ref) => ref !== null).sort()).toEqual(visible.map((doc) => doc.ref).sort());
      expect(named.filter((ref) => ref === null)).toHaveLength(2);
    });
  });

  it('[api:mcp-doc-links-http] the session undo takes both writes back as the person, and the preview names the doc', async () => {
    const task = await newTask('Task of the undo');
    const added = await newDoc('Doc linked in the session');
    const kept = await newDoc('Doc unlinked in the session');
    const before = await personLink(task.id, kept.id);
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(grant.token, async (mcp) => {
      structured(await mcp.call('link_doc', { ref: task.ref, doc: added.ref, idempotencyKey: 'un-1' }), LinkDocToolOutput);
      structured(await mcp.call('unlink_doc', { ref: task.ref, linkId: before.id, idempotencyKey: 'un-2' }), UnlinkDocToolOutput);
    });
    await endSession(core, world.fx.ctx, grant.sessionId);

    const preview = await core.previewUndoAgentSession(world.fx.ctx, grant.sessionId);
    expect(preview.items.map((item) => [item.ref, item.reason, item.detail])).toEqual([
      [task.ref, 'link_added_by_session', { kind: 'link', relation: 'related', otherRef: added.ref }],
      [task.ref, 'link_removed_by_session', { kind: 'link', relation: 'related', otherRef: kept.ref }],
    ]);
    await core.undoAgentSession(world.fx.ctx, grant.sessionId, key());
    expect((await core.listTaskDocs(world.fx.ctx, task.id, {})).items.map((reference) => reference.item.ref)).toEqual([kept.ref]);
  });
});
