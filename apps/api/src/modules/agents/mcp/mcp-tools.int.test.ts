import {
  AddCommentToolOutput,
  AppendToDocToolOutput,
  AttachFileToolOutput,
  ReadAttachmentToolOutput,
  CreateDocToolOutput,
  DetachFileToolOutput,
  EditDocToolOutput,
  GetContextToolOutput,
  GetItemToolOutput,
  GetPlanToolOutput,
  FindTasksToolOutput,
  ListTasksToolOutput,
  MCP_TOOL_NAMES,
  ProposePlanToolOutput,
  SearchToolOutput,
  CreateTaskToolOutput,
  UpdateTaskToolOutput,
  CreateSpaceToolOutput,
  CreateFolderToolOutput,
  CreateListToolOutput,
  McpToolName,
  AddReminderToolOutput,
  LinkDocToolOutput,
  LinkTasksToolOutput,
  ListReferencesToolOutput,
  RemoveReminderToolOutput,
  RenameDocToolOutput,
  ArchiveDocToolOutput,
  DeleteDocToolOutput,
  RestoreDocFromTrashToolOutput,
  MoveDocToolOutput,
  MoveFolderToolOutput,
  MoveListToolOutput,
  ReorderSpaceToolOutput,
  RestoreDocToolOutput,
  RenameFolderToolOutput,
  RenameListToolOutput,
  RenameSpaceToolOutput,
  SetTaskRecurrenceToolOutput,
  UnlinkDocToolOutput,
  UnlinkTasksToolOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { activitySessions, buildWorld, createList, createTaskViaCore, insertFileRow, issueConnection, KEYWORD, newAgentGrant, newReadToken, openTestDb, sessionUsage, taskState, type TestDb, type World } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const IMPORT_TOOLS: readonly string[] = ['begin_import', 'record_import_note', 'finish_import', 'set_task_tags', 'set_task_fields', 'update_checklist', 'set_task_parent', 'get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity', 'list_doc_versions', 'get_doc_version'];

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let tightApi: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  tightApi = await startApi(core, clock, { responseTokenLimit: 700 });
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await tightApi.close();
  await api.close();
  await testDb.dispose();
});

const tokensOf = (reply: ToolReply) => Math.ceil(jsonOf(reply).length / 4);
const traceOf = (reply: ToolReply) => (reply.isError === true ? errorOf(reply).traceId : z.object({ trace_id: z.string() }).parse(reply.structuredContent).trace_id);
const refsOf = (reply: ToolReply) => structured(reply, SearchToolOutput).items.map((item) => item.ref);

async function withClient<T>(url: string, token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(url, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

describe('[mcp:read-no-session] reads only need the token', () => {
  it('[mcp:read-no-session] a token without a creation session searches, reads a task and lists a list', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);

    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const found = await mcp.call('search', { q: KEYWORD });
      const item = await mcp.call('get_item', { ref: world.tasks.direct[0]?.ref });
      const list = await mcp.call('list_tasks', { listId: world.listDirect });

      expect(refsOf(found)).toEqual(expect.arrayContaining(world.tasks.direct.map((task) => task.ref)));
      expect(structured(item, GetItemToolOutput).item.descriptionMd).toBe('Check **the script**.');
      expect(structured(list, ListTasksToolOutput).items.map((task) => task.ref)).toEqual(expect.arrayContaining(world.tasks.direct.map((task) => task.ref)));
      expect(jsonOf(item)).toContain('"descriptionMd":"Check **the script**."');
    });
  });

  it('[mcp:search-with-excerpt] the MCP search returns the description excerpt coming from Postgres, in structuredContent and in the JSON of the text', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);

    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const found = await mcp.call('search', { q: 'script', limit: 50 });

      const [script, ...others] = structured(found, SearchToolOutput).items;
      expect(script?.ref).toBe(world.tasks.direct[0]?.ref);
      expect(script?.snippet).toEqual([
        { text: 'Check the ', match: false },
        { text: 'script', match: true },
        { text: '.', match: false },
      ]);
      expect(others).toEqual([]);
      expect(jsonOf(found)).toContain('"snippet":[{"text":"Check the ","match":false},{"text":"script","match":true},{"text":".","match":false}]');
    });
  });

  it('[mcp:read-no-session] the same token without a session does not write: forbidden, and nothing is created', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const before = await core.listTasks(world.fx.ctx, { listId: world.listDirect });

    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const reply = await mcp.call('create_task', { listId: world.listDirect, title: 'No session', idempotencyKey: 'reader-1' });
      expect(errorOf(reply).code).toBe('forbidden');
    });

    expect((await core.listTasks(world.fx.ctx, { listId: world.listDirect })).total).toBe(before.total);
  });
});

describe('[mcp:write-with-session] writing requires a creation session, and the consumption goes up', () => {
  it('[mcp:write-with-session] with an active session: creates the task and the operation’s consumption goes from 0 to 1', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_task).toBe(0);

    const created = await withClient(api.mcpUrl, grant.token, async (mcp) =>
      structured(await mcp.call('create_task', { listId: world.listDirect, title: 'Created by the agent', idempotencyKey: 'session-1' }), CreateTaskToolOutput),
    );

    expect(created.replayed).toBe(false);
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_task).toBe(1);
    expect((await taskState(testDb.db, world.fx.workspaceId, created.id)).title).toBe('Created by the agent');
    const creations = (await activitySessions(testDb.db, world.fx.workspaceId)).filter((entry) => entry.operation === 'create_task' && entry.sessionId === grant.sessionId);
    expect(creations).toHaveLength(1);
  });

  it('[mcp:write-with-session] each of the five writes debits its operation and creates what was asked', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const space = structured(await mcp.call('create_space', { name: 'Agent space', idempotencyKey: 'five-1' }), CreateSpaceToolOutput);
      const folder = structured(await mcp.call('create_folder', { spaceId: space.id, name: 'Folder from the agent', idempotencyKey: 'five-2' }), CreateFolderToolOutput);
      const list = structured(await mcp.call('create_list', { spaceId: space.id, folderId: folder.id, name: 'Agent list', idempotencyKey: 'five-3' }), CreateListToolOutput);
      const task = structured(await mcp.call('create_task', { listId: list.id, title: 'Task from the agent', idempotencyKey: 'five-4' }), CreateTaskToolOutput);
      const updated = structured(
        await mcp.call('update_task', { taskId: task.id, expectedRevision: task.revision, changes: { priority: 'high' }, idempotencyKey: 'five-5' }),
        UpdateTaskToolOutput,
      );

      expect(updated.revision).toBe(task.revision + 1);
      expect((await core.getHierarchy(world.fx.ctx)).spaces.find((candidate) => candidate.id === space.id)?.folders[0]?.lists[0]?.id).toBe(list.id);
      expect((await taskState(testDb.db, world.fx.workspaceId, task.id)).priority).toBe('high');
    });

    const { used } = await sessionUsage(testDb.db, grant.sessionId);
    expect(used).toMatchObject({ create_space: 1, create_folder: 1, create_list: 1, create_task: 1, update_task: 1 });
    expect(Object.values(used).reduce((sum, count) => sum + count, 0)).toBe(5);
  });

  it('[mcp:write-with-session] a read-only connection: forbidden with the missing scope, nothing created', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const reply = await mcp.call('create_space', { name: 'Space without session', idempotencyKey: 'without-session-1' });
      expect(errorOf(reply)).toMatchObject({ code: 'forbidden', details: { scope: 'structure:write' } });
      expect(errorOf(reply).message).toContain('structure:write');
    });
    const spaces = (await core.getHierarchy(world.fx.ctx)).spaces.map((space) => space.name);
    expect(spaces).not.toContain('Space without session');
  });
});

describe('[mcp:filter-no-priority] and [mcp:subtasks-same-format] the vocabulary of the reads, against Postgres', () => {
  const ids: { list: string; unprioritizedA: string; urgent: string; unprioritizedB: string; closedChild: string } = { list: '', unprioritizedA: '', urgent: '', unprioritizedB: '', closedChild: '' };

  beforeAll(async () => {
    const { workspaceId, actorId } = world.fx;
    const created = await createList(testDb.db, { workspaceId, spaceId: world.space, name: 'List of the vocabulary', position: 'a6' });
    const make = (title: string, extra: { priority?: 'urgent' | 'high'; parentTaskId?: string; statusId?: string } = {}) =>
      createTaskViaCore(testDb.db, { workspaceId, actorId, listId: created.list.id, title, ...extra });
    const unprioritizedA = await make('No priority A');
    const urgent = await make('Urgent', { priority: 'urgent' });
    const unprioritizedB = await make('No priority B');
    await make('High', { priority: 'high' });
    const closedChild = await make('Child closed', { parentTaskId: urgent.id, statusId: created.closed.id });
    await make('Child open 1', { parentTaskId: urgent.id });
    await make('Child open 2', { parentTaskId: urgent.id });
    Object.assign(ids, { list: created.list.id, unprioritizedA: unprioritizedA.ref, urgent: urgent.ref, unprioritizedB: unprioritizedB.ref, closedChild: closedChild.ref });
  });

  it('[mcp:filter-no-priority] null in the filter returns only the tasks without priority; with urgent, it adds the urgent ones; none is refused', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);

    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const without = structured(await mcp.call('list_tasks', { listId: ids.list, filters: { priorities: [null] } }), ListTasksToolOutput);
      const withUrgent = structured(await mcp.call('list_tasks', { listId: ids.list, filters: { priorities: ['urgent', null] } }), ListTasksToolOutput);
      const refused = await mcp.call('list_tasks', { listId: ids.list, filters: { priorities: ['none'] } });

      expect(without.items.map((task) => task.ref).sort()).toEqual([ids.unprioritizedA, ids.unprioritizedB].sort());
      expect(without.items.every((task) => task.priority === null)).toBe(true);
      expect(without.total).toBe(2);
      expect(withUrgent.items.map((task) => task.ref).sort()).toEqual([ids.unprioritizedA, ids.urgent, ids.unprioritizedB].sort());
      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['arguments', 'filters', 'priorities', '0'], code: 'invalid_value' }] } });
    });
  });

  it('[mcp:subtasks-same-format] list_tasks and get_item return the same task’s subtasks as the same { total, closed }, and get_item brings the links', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);

    await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const listed = structured(await mcp.call('list_tasks', { listId: ids.list, limit: 100 }), ListTasksToolOutput);
      const read = structured(await mcp.call('get_item', { ref: ids.urgent }), GetItemToolOutput);
      const leaf = structured(await mcp.call('get_item', { ref: ids.unprioritizedA }), GetItemToolOutput);

      expect(listed.items.find((task) => task.ref === ids.urgent)?.subtasks).toEqual({ total: 3, closed: 1 });
      expect(read.subtasks).toEqual({ total: 3, closed: 1 });
      expect(read.subtaskLinks).toHaveLength(3);
      expect(read.subtaskLinks.filter((link) => link.statusGroup === 'closed').map((link) => link.ref)).toEqual([ids.closedChild]);
      expect(leaf.subtasks).toEqual({ total: 0, closed: 0 });
      expect(leaf.subtaskLinks).toEqual([]);
    });
  });
});

describe('[mcp:missing-scope-http] a write without its scope', () => {
  it('[mcp:missing-scope-http] the real MCP client gets forbidden with the scope in the structured error and in the JSON text, and the writes the connection has keep working', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), scopes: ['tasks:write'] });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const refused = await mcp.call('create_space', { name: 'No permission', idempotencyKey: 'scope-1' });
      const doc = await mcp.call('create_doc', { title: 'No permission', location: { kind: 'list', id: world.listDirect }, idempotencyKey: 'scope-2' });
      const task = await mcp.call('create_task', { listId: world.listDirect, title: 'With permission', idempotencyKey: 'scope-3' });

      expect(refused.isError).toBe(true);
      expect(errorOf(refused).details).toEqual({ scope: 'structure:write' });
      expect(jsonOf(refused)).toContain('"scope":"structure:write"');
      expect(errorOf(doc)).toMatchObject({ code: 'forbidden', details: { scope: 'docs:write' } });
      expect(task.isError).toBeUndefined();
    });
    expect((await core.getHierarchy(world.fx.ctx)).spaces.map((space) => space.name)).not.toContain('No permission');
    const { used } = await sessionUsage(testDb.db, grant.sessionId);
    expect(used.create_task).toBe(1);
    expect(Object.values(used).reduce((sum, count) => sum + count, 0)).toBe(1);
  });
});

describe('[mcp:idempotent-repeat] the same key returns the stored response', () => {
  it('[mcp:idempotent-repeat] a repeated create_task returns the same task with replayed, without creating another nor debiting again', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const args = { listId: world.listDirect, title: 'Supplier contract', idempotencyKey: 'repeats-1' };

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const first = structured(await mcp.call('create_task', args), CreateTaskToolOutput);
      const again = structured(await mcp.call('create_task', args), CreateTaskToolOutput);

      expect(first.replayed).toBe(false);
      expect(again).toMatchObject({ id: first.id, ref: first.ref, revision: first.revision, replayed: true });
      expect(jsonOf(await mcp.call('create_task', args))).toContain('"replayed":true');
    });

    expect((await sessionUsage(testDb.db, grant.sessionId)).used.create_task).toBe(1);
    const found = await core.searchTasks(world.fx.ctx, { q: 'Supplier contract' });
    expect(found.items).toHaveLength(1);
  });

  it('[mcp:idempotent-repeat] the same key with another request is conflict idempotency', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      await mcp.call('create_task', { listId: world.listDirect, title: 'Original request', idempotencyKey: 'other-request' });
      const reply = await mcp.call('create_task', { listId: world.listDirect, title: 'Request different', idempotencyKey: 'other-request' });
      expect(errorOf(reply)).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
    });
  });

  it('[mcp:idempotent-repeat] repeated create_space, create_folder, create_list and update_task return the same result, without a new effect', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const space = structured(await mcp.call('create_space', { name: 'Repeated space', idempotencyKey: 'rep-s' }), CreateSpaceToolOutput);
      const spaceAgain = structured(await mcp.call('create_space', { name: 'Repeated space', idempotencyKey: 'rep-s' }), CreateSpaceToolOutput);
      const folder = structured(await mcp.call('create_folder', { spaceId: space.id, name: 'Folder repeated', idempotencyKey: 'rep-f' }), CreateFolderToolOutput);
      const folderAgain = structured(await mcp.call('create_folder', { spaceId: space.id, name: 'Folder repeated', idempotencyKey: 'rep-f' }), CreateFolderToolOutput);
      const list = structured(await mcp.call('create_list', { spaceId: space.id, name: 'List repeated', idempotencyKey: 'rep-l' }), CreateListToolOutput);
      const listAgain = structured(await mcp.call('create_list', { spaceId: space.id, name: 'List repeated', idempotencyKey: 'rep-l' }), CreateListToolOutput);
      const task = structured(await mcp.call('create_task', { listId: list.id, title: 'To update', idempotencyKey: 'rep-t' }), CreateTaskToolOutput);
      const update = { taskId: task.id, expectedRevision: task.revision, changes: { title: 'Updated once' }, idempotencyKey: 'rep-u' };
      const updated = structured(await mcp.call('update_task', update), UpdateTaskToolOutput);
      const updatedAgain = structured(await mcp.call('update_task', update), UpdateTaskToolOutput);

      expect([spaceAgain.id, spaceAgain.replayed]).toEqual([space.id, true]);
      expect([folderAgain.id, folderAgain.replayed]).toEqual([folder.id, true]);
      expect([listAgain.id, listAgain.replayed]).toEqual([list.id, true]);
      expect(updatedAgain).toMatchObject({ id: updated.id, revision: updated.revision, replayed: true });
      expect((await taskState(testDb.db, world.fx.workspaceId, task.id)).revision).toBe(task.revision + 1);
    });

    expect((await core.getHierarchy(world.fx.ctx)).spaces.filter((space) => space.name === 'Repeated space')).toHaveLength(1);
    const { used } = await sessionUsage(testDb.db, grant.sessionId);
    expect(used).toMatchObject({ create_space: 1, create_folder: 1, create_list: 1, create_task: 1, update_task: 1 });
    expect(Object.values(used).reduce((sum, count) => sum + count, 0)).toBe(5);
  });
});

describe('[mcp:revision-conflict] expected revision different from the current one', () => {
  it('[mcp:revision-conflict] the revision read in get_item is updated; the old revision is conflict revision, without writing or debiting', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const created = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'To review', idempotencyKey: 'rev-0' }), CreateTaskToolOutput);
      const read = structured(await mcp.call('get_item', { id: created.id }), GetItemToolOutput);
      expect(read.item.revision).toBe(created.revision);

      const ok = structured(
        await mcp.call('update_task', { taskId: created.id, expectedRevision: read.item.revision, changes: { title: 'New title' }, idempotencyKey: 'rev-1' }),
        UpdateTaskToolOutput,
      );
      expect(ok.revision).toBe(read.item.revision + 1);
      const usedAfterOk = (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;

      const stale = await mcp.call('update_task', { taskId: created.id, expectedRevision: read.item.revision, changes: { title: 'Title old' }, idempotencyKey: 'rev-2' });

      expect(errorOf(stale)).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });
      expect(jsonOf(stale)).toContain('Read the task again');
      expect((await taskState(testDb.db, world.fx.workspaceId, created.id)).title).toBe('New title');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(usedAfterOk);
    });
  });
});

describe('[mcp:cursor-continues] the cursor continues from where the response stopped', () => {
  const longTitle = (n: number) => `Task of pagination ${String(n)} ${KEYWORD} ${'detail '.repeat(30)}`;
  let paginated: string;
  let ids: string[];

  beforeAll(async () => {
    const created = await createList(testDb.db, { workspaceId: world.fx.workspaceId, spaceId: world.space, name: 'List of the pagination', position: 'a5' });
    paginated = created.list.id;
    ids = [];
    for (let n = 1; n <= 12; n += 1) {
      ids.push((await createTaskViaCore(testDb.db, { workspaceId: world.fx.workspaceId, actorId: world.fx.actorId, listId: paginated, title: longTitle(n) })).id);
    }
  });

  it('[mcp:cursor-continues] list_tasks: the pages by cursor gather all the tasks, in the core’s order, without repeating', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const expected = (await core.listTasks(world.fx.ctx, { listId: paginated, limit: 100 })).items.map((task) => task.id);

    const seen = await withClient(api.mcpUrl, reader.token, async (mcp) => {
      const collected: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: z.output<typeof ListTasksToolOutput> = structured(await mcp.call('list_tasks', { listId: paginated, limit: 5, ...(cursor === null ? {} : { cursor }) }), ListTasksToolOutput);
        collected.push(...page.items.map((task) => task.id));
        expect(page.total).toBe(12);
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor !== null);
      expect(pages).toBe(3);
      return collected;
    });

    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(12);
  });

  it('[mcp:cursor-continues] list_tasks cut by the size limit: each page fits, the cursor is the core’s one and the sum is the whole list', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const expected = (await core.listTasks(world.fx.ctx, { listId: paginated, limit: 100 })).items.map((task) => task.id);

    const { seen, pages } = await withClient(tightApi.mcpUrl, reader.token, async (mcp) => {
      const collected: string[] = [];
      let cursor: string | null = null;
      let count = 0;
      do {
        const reply = await mcp.call('list_tasks', { listId: paginated, limit: 100, ...(cursor === null ? {} : { cursor }) });
        const page: z.output<typeof ListTasksToolOutput> = structured(reply, ListTasksToolOutput);
        expect(tokensOf(reply)).toBeLessThanOrEqual(700);
        expect(page.items.length).toBeGreaterThan(0);
        collected.push(...page.items.map((task) => task.id));
        cursor = page.nextCursor;
        count += 1;
      } while (cursor !== null);
      return { seen: collected, pages: count };
    });

    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(expected);
  });

  it('[mcp:cursor-continues] search: the cursor brings the rest of the results when the response is cut, without repeating', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const all = (await core.searchTasks(world.fx.ctx, { q: KEYWORD, limit: 50 })).items.map((hit) => hit.id);
    expect(all.length).toBeGreaterThan(15);

    const { seen, pages } = await withClient(tightApi.mcpUrl, reader.token, async (mcp) => {
      const collected: string[] = [];
      let cursor: string | null = null;
      let count = 0;
      do {
        const reply = await mcp.call('search', { q: KEYWORD, limit: 50, ...(cursor === null ? {} : { cursor }) });
        const page: z.output<typeof SearchToolOutput> = structured(reply, SearchToolOutput);
        expect(tokensOf(reply)).toBeLessThanOrEqual(700);
        collected.push(...page.items.map((hit) => hit.id));
        cursor = page.nextCursor;
        count += 1;
      } while (cursor !== null);
      return { seen: collected, pages: count };
    });

    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(all);
  });

  it('[mcp:cursor-continues] get_item: the long description comes in parts, and the continuation rebuilds it whole (with emoji and accent)', async () => {
    const description = Array.from({ length: 2500 }, (_, index) => (index % 11 === 0 ? '🚀 ' : 'crème brûlée, ')).join('\n');
    const task = await createTaskViaCore(testDb.db, { workspaceId: world.fx.workspaceId, actorId: world.fx.actorId, listId: paginated, title: `Long description ${KEYWORD}`, descriptionMd: description });
    const reader = await newReadToken(core, world, testDb, undefined);

    const { rebuilt, pages } = await withClient(tightApi.mcpUrl, reader.token, async (mcp) => {
      let text = '';
      let cursor: string | null = null;
      let count = 0;
      do {
        const reply = await mcp.call('get_item', { id: task.id, ...(cursor === null ? {} : { cursor }) });
        const page: z.output<typeof GetItemToolOutput> = structured(reply, GetItemToolOutput);
        expect(tokensOf(reply)).toBeLessThanOrEqual(700);
        expect(page.item.descriptionOffset).toBe(Array.from(text).length);
        text += page.item.descriptionMd;
        cursor = page.nextCursor;
        count += 1;
      } while (cursor !== null);
      return { rebuilt: text, pages: count };
    });

    expect(pages).toBeGreaterThan(3);
    expect(rebuilt).toBe(description);
  });
});

describe('[mcp:tool-invariants] what applies to all tools', () => {
  const hostile = () => ({
    workspaceId: world.stranger.fx.workspaceId,
    actorId: world.stranger.fx.actorId,
    agentActorId: world.stranger.fx.agentActorId,
    sessionId: 'session-of-other',
    tokenId: '019a0000-0000-7000-8000-00000000cafe',
  });

  it('[mcp:tool-invariants] walks the tools (except the import ones): another person’s workspace, archived and deleted ones out, size limit, trace_id and no argument changes the workspace or the actor', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const own = world.tasks.direct[0];
    if (own === undefined) throw new Error('the test world needs a task');
    const replies: { tool: McpToolName; reply: ToolReply }[] = [];

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const call = async (tool: McpToolName, args: Record<string, unknown>) => {
        const reply = await mcp.call(tool, { ...args, ...hostile() });
        replies.push({ tool, reply });
        return reply;
      };

      const found = structured(await call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items.map((hit) => hit.id);
      expect(found).toContain(own.id);
      expect(found).not.toContain(world.tasks.archived.id);
      expect(found).not.toContain(world.tasks.deleted.id);
      expect(found).not.toContain(world.stranger.task.id);

      const missing = errorOf(await call('get_item', { id: '019a0000-0000-7000-8000-00000000aaaa' }));
      for (const hidden of [world.tasks.archived, world.tasks.deleted, world.stranger.task]) {
        const error = errorOf(await call('get_item', { id: hidden.id }));
        expect({ code: error.code, details: error.details }).toEqual({ code: missing.code, details: missing.details });
      }
      expect(structured(await call('get_item', { id: own.id }), GetItemToolOutput).item.id).toBe(own.id);

      const missingContext = errorOf(await call('get_context', { ref: 'TASK-999999' }));
      for (const hidden of [world.tasks.archived, world.tasks.deleted]) {
        const error = errorOf(await call('get_context', { ref: hidden.ref }));
        expect({ code: error.code, details: error.details }).toEqual({ code: missingContext.code, details: missingContext.details });
      }
      expect(structured(await call('get_context', { ref: own.ref }), GetContextToolOutput).center.id).toBe(own.id);

      const listed = structured(await call('list_tasks', { listId: world.listDirect, limit: 100 }), ListTasksToolOutput).items.map((task) => task.id);
      expect(listed).toContain(own.id);
      expect(listed).not.toContain(world.tasks.archived.id);
      expect(listed).not.toContain(world.tasks.deleted.id);
      expect(errorOf(await call('list_tasks', { listId: world.stranger.fx.listId })).details).toEqual({ resource: 'list' });

      const foundIds = structured(await call('find_tasks', { listIds: [world.listDirect], limit: 100 }), FindTasksToolOutput).items.map((task) => task.id);
      expect(foundIds).toContain(own.id);
      expect(foundIds).not.toContain(world.tasks.archived.id);
      expect(foundIds).not.toContain(world.tasks.deleted.id);
      expect(structured(await call('find_tasks', { limit: 100 }), FindTasksToolOutput).items.map((task) => task.id)).not.toContain(world.stranger.task.id);
      expect(errorOf(await call('find_tasks', { listIds: [world.stranger.fx.listId] })).details).toEqual({ resource: 'list' });

      expect(errorOf(await call('create_folder', { spaceId: world.stranger.fx.spaceId, name: 'Intruder', idempotencyKey: 'inv-1' })).details).toEqual({ resource: 'space' });
      expect(errorOf(await call('create_list', { spaceId: world.stranger.fx.spaceId, name: 'Intruder', idempotencyKey: 'inv-2' })).details).toEqual({ resource: 'space' });
      expect(errorOf(await call('create_task', { listId: world.stranger.fx.listId, title: 'Intruder', idempotencyKey: 'inv-3' })).details).toEqual({ resource: 'list' });
      expect(errorOf(await call('update_task', { taskId: world.stranger.task.id, expectedRevision: 1, changes: { title: 'Intruder' }, idempotencyKey: 'inv-4' })).details).toEqual({ resource: 'task' });
      for (const hidden of [world.tasks.deleted, world.stranger.task]) {
        expect(errorOf(await call('add_comment', { taskId: hidden.id, bodyMd: 'Intruder', idempotencyKey: `inv-c-${hidden.id}` })).details).toEqual({ resource: 'task' });
      }
      expect(errorOf(await call('add_comment', { taskId: world.tasks.archived.id, bodyMd: 'Archived one', idempotencyKey: 'inv-c-archived' })).details).toEqual({
        issues: [{ path: ['taskId'], code: 'task_archived' }],
      });

      const space = structured(await call('create_space', { name: 'Space of the invariant', idempotencyKey: 'inv-5' }), CreateSpaceToolOutput);
      const task = structured(await call('create_task', { listId: world.listDirect, title: 'Task of the invariant', idempotencyKey: 'inv-6' }), CreateTaskToolOutput);
      const folder = structured(await call('create_folder', { spaceId: space.id, name: 'Folder of the invariant', idempotencyKey: 'inv-7' }), CreateFolderToolOutput);
      const list = structured(await call('create_list', { spaceId: space.id, name: 'List of the invariant', idempotencyKey: 'inv-8' }), CreateListToolOutput);
      structured(await call('update_task', { taskId: task.id, expectedRevision: task.revision, changes: { priority: 'urgent' }, idempotencyKey: 'inv-9' }), UpdateTaskToolOutput);
      const commented = structured(await call('add_comment', { taskId: task.id, bodyMd: 'Comment of the invariant', idempotencyKey: 'inv-10' }), AddCommentToolOutput);
      expect((await core.listComments(world.fx.ctx, task.id, {})).items.map((entry) => [entry.id, entry.author.id])).toEqual([[commented.id, agentActorId]]);

      expect(errorOf(await call('create_doc', { title: 'Intruder', location: { kind: 'space', id: world.stranger.fx.spaceId }, idempotencyKey: 'inv-d1' })).details).toEqual({ resource: 'space' });
      expect(errorOf(await call('append_to_doc', { doc: 'DOC-999', contentMd: 'Intruder', idempotencyKey: 'inv-d2' })).details).toEqual({ resource: 'doc' });
      expect(errorOf(await call('edit_doc', { doc: 'DOC-999', contentMd: 'Intruder', idempotencyKey: 'inv-d3' })).details).toEqual({ resource: 'doc' });
      const doc = structured(await call('create_doc', { title: 'Doc of the invariant', location: { kind: 'list', id: world.listDirect }, contentMd: 'Text.', idempotencyKey: 'inv-11' }), CreateDocToolOutput);
      structured(await call('append_to_doc', { doc: doc.ref, contentMd: 'More text.', idempotencyKey: 'inv-12' }), AppendToDocToolOutput);
      structured(await call('edit_doc', { doc: doc.ref, edits: [{ oldText: 'Text.', newText: 'Text edited.' }], idempotencyKey: 'inv-12b' }), EditDocToolOutput);
      expect(await core.getDoc(world.fx.ctx, doc.id)).toMatchObject({ createdByActorId: agentActorId, contentMd: 'Text.' });

      const missingNode = '019a0000-0000-7000-8000-00000000aaad';
      expect(errorOf(await call('rename_space', { id: world.stranger.fx.spaceId, name: 'Intruder', idempotencyKey: 'inv-r1' })).details).toEqual({ resource: 'space' });
      expect(errorOf(await call('rename_folder', { id: missingNode, name: 'Intruder', idempotencyKey: 'inv-r2' })).details).toEqual({ resource: 'folder' });
      expect(errorOf(await call('rename_list', { id: world.stranger.fx.listId, name: 'Intruder', idempotencyKey: 'inv-r3' })).details).toEqual({ resource: 'list' });
      expect(errorOf(await call('rename_doc', { doc: 'DOC-999', title: 'Intruder', idempotencyKey: 'inv-r4' })).details).toEqual({ resource: 'doc' });
      expect(structured(await call('rename_space', { id: space.id, name: 'Space renamed', idempotencyKey: 'inv-r5' }), RenameSpaceToolOutput).name).toBe('Space renamed');
      expect(structured(await call('rename_folder', { id: folder.id, name: 'Folder renamed', idempotencyKey: 'inv-r6' }), RenameFolderToolOutput).name).toBe('Folder renamed');
      expect(structured(await call('rename_list', { id: list.id, name: 'List renamed', idempotencyKey: 'inv-r7' }), RenameListToolOutput).name).toBe('List renamed');
      expect(structured(await call('rename_doc', { doc: doc.ref, title: 'Doc renamed', idempotencyKey: 'inv-r8' }), RenameDocToolOutput)).toMatchObject({ id: doc.id, title: 'Doc renamed', revision: 2 });
      const renames = (await core.listSessionWrites(world.fx.ctx, grant.sessionId, { limit: 100 })).items.filter((entry) => entry.operation.startsWith('rename_'));
      expect(renames.map((entry) => [entry.operation, entry.target.kind, entry.target.name]).sort()).toEqual([
        ['rename_doc', 'doc', 'Doc renamed'],
        ['rename_folder', 'folder', 'Folder renamed'],
        ['rename_list', 'list', 'List renamed'],
        ['rename_space', 'space', 'Space renamed'],
      ]);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.rename).toBe(4);

      for (const tool of ['archive_doc', 'delete_doc', 'restore_doc', 'restore_doc_from_trash'] as const) {
        expect(errorOf(await call(tool, { ref: 'DOC-999', idempotencyKey: `inv-l-${tool}` })).details).toEqual({ resource: 'doc' });
      }
      expect(structured(await call('archive_doc', { ref: doc.ref, idempotencyKey: 'inv-l1' }), ArchiveDocToolOutput)).toMatchObject({ id: doc.id, state: 'archived' });
      expect(structured(await call('restore_doc', { ref: doc.ref, idempotencyKey: 'inv-l2' }), RestoreDocToolOutput).state).toBe('active');
      expect(structured(await call('delete_doc', { ref: doc.ref, idempotencyKey: 'inv-l3' }), DeleteDocToolOutput).state).toBe('trash');
      expect(structured(await call('restore_doc_from_trash', { ref: doc.ref, idempotencyKey: 'inv-l4' }), RestoreDocFromTrashToolOutput).state).toBe('active');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used).toMatchObject({ archive_doc: 2, delete_doc: 2 });

      expect(errorOf(await call('move_list', { id: world.stranger.fx.listId, spaceId: space.id, folderId: null, idempotencyKey: 'inv-m0' })).details).toEqual({ resource: 'list' });
      expect(structured(await call('move_list', { id: list.id, spaceId: space.id, folderId: folder.id, idempotencyKey: 'inv-m1' }), MoveListToolOutput)).toMatchObject({ id: list.id, folderId: folder.id, changed: true });
      expect(structured(await call('move_folder', { id: folder.id, spaceId: space.id, parentFolderId: null, idempotencyKey: 'inv-m2' }), MoveFolderToolOutput).changed).toBe(false);
      expect(structured(await call('move_doc', { doc: doc.ref, location: { kind: 'list', id: list.id }, idempotencyKey: 'inv-m3' }), MoveDocToolOutput)).toMatchObject({ id: doc.id, changed: true });
      expect(structured(await call('reorder_space', { id: space.id, afterSpaceId: world.space, idempotencyKey: 'inv-m4' }), ReorderSpaceToolOutput).changed).toBe(true);
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.move_structure).toBe(4);

      expect(errorOf(await call('propose_plan', { kind: 'archive', title: 'Intruder', taskIds: [world.stranger.task.id], idempotencyKey: 'inv-p1' })).details).toEqual({ resource: 'task' });
      const proposed = structured(
        await call('propose_plan', { kind: 'bulk_update', title: 'Priority of the invariant', taskIds: [task.id], changes: { priority: 'normal' }, idempotencyKey: 'inv-13' }),
        ProposePlanToolOutput,
      );
      expect(structured(await call('get_plan', { planId: proposed.plan.id }), GetPlanToolOutput).plan).toMatchObject({ id: proposed.plan.id, state: 'pending' });
      expect((await core.getPlan(world.fx.ctx, proposed.plan.id)).agentActorId).toBe(agentActorId);
      expect(errorOf(await call('get_plan', { planId: '019a0000-0000-7000-8000-00000000aaab' })).details).toEqual({ resource: 'plan' });

      const nothing = '019a0000-0000-7000-8000-00000000aaac';
      const writes = {
        link_tasks: { otherRef: own.ref, kind: 'related' },
        unlink_tasks: { linkId: nothing },
        set_task_recurrence: { recurrence: null },
        add_reminder: { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } },
        remove_reminder: { reminderId: nothing },
      } as const;
      for (const [tool, args] of Object.entries(writes)) {
        expect(errorOf(await call(McpToolName.parse(tool), { ref: world.tasks.deleted.ref, idempotencyKey: `inv-w-${tool}`, ...args })).details).toEqual({ resource: 'task' });
      }
      const linked = structured(await call('link_tasks', { ref: task.ref, otherRef: own.ref, kind: 'related', idempotencyKey: 'inv-14' }), LinkTasksToolOutput);
      structured(await call('unlink_tasks', { ref: task.ref, linkId: linked.link.id, idempotencyKey: 'inv-15' }), UnlinkTasksToolOutput);
      structured(await call('set_task_recurrence', { ref: task.ref, recurrence: { rule: { kind: 'daily' }, from: 'due' }, idempotencyKey: 'inv-16' }), SetTaskRecurrenceToolOutput);
      const reminded = structured(await call('add_reminder', { ref: task.ref, trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' }, idempotencyKey: 'inv-17' }), AddReminderToolOutput);
      structured(await call('remove_reminder', { ref: task.ref, reminderId: reminded.reminder.id, idempotencyKey: 'inv-18' }), RemoveReminderToolOutput);
      const taskWrites = (await core.listTaskActivity(world.fx.ctx, task.id, {})).items.filter((entry) =>
        ['add_link', 'remove_link', 'set_recurrence', 'add_reminder', 'remove_reminder'].includes(entry.operation),
      );
      expect(taskWrites.map((entry) => [entry.operation, entry.actor.id])).toEqual([
        ['add_link', agentActorId],
        ['remove_link', agentActorId],
        ['set_recurrence', agentActorId],
        ['add_reminder', agentActorId],
        ['remove_reminder', agentActorId],
      ]);

      const seededFile = await insertFileRow(testDb.db, {
        workspaceId: world.fx.workspaceId,
        authorActorId: world.fx.actorId,
        title: 'invariant.pdf',
        ref: 'FILE-901',
        state: 'available',
        availableAt: new Date(),
        sizeBytes: 32,
        sha256: 'f'.repeat(64),
      });
      await core.addAttachment(world.fx.ctx, own.id, { fileId: seededFile.item.id }, 'inv-seed');
      expect(errorOf(await call('attach_file', { ref: world.tasks.deleted.ref, fileRef: seededFile.item.ref, idempotencyKey: 'inv-a1' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('detach_file', { ref: world.tasks.deleted.ref, attachmentId: nothing, idempotencyKey: 'inv-a2' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('upload_attachment', { ref: world.tasks.deleted.ref, name: 'x.txt', contentText: 'oi', idempotencyKey: 'inv-a3' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('begin_upload', { ref: world.tasks.deleted.ref, name: 'x.txt' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('begin_download', { fileRef: 'FILE-999999' })).details).toEqual({ resource: 'file' });
      expect(errorOf(await call('read_attachment', { fileRef: 'FILE-999999' })).details).toEqual({ resource: 'file' });
      expect(structured(await call('read_attachment', { fileRef: seededFile.item.ref }), ReadAttachmentToolOutput)).toMatchObject({ extraction: 'pending', text: '', nextCursor: null, file: { ref: seededFile.item.ref } });
      expect(errorOf(await call('begin_download', { fileRef: seededFile.item.ref })).code).toBe('storage_unavailable');
      const attached = structured(await call('attach_file', { ref: task.ref, fileRef: seededFile.item.ref, idempotencyKey: 'inv-19' }), AttachFileToolOutput);
      structured(await call('detach_file', { ref: task.ref, attachmentId: attached.attachment.id, idempotencyKey: 'inv-20' }), DetachFileToolOutput);
      const attachmentWrites = (await core.listTaskActivity(world.fx.ctx, task.id, {})).items.filter((entry) =>
        ['add_attachment', 'remove_attachment'].includes(entry.operation),
      );
      expect(attachmentWrites.map((entry) => [entry.operation, entry.actor.id])).toEqual([
        ['add_attachment', agentActorId],
        ['remove_attachment', agentActorId],
      ]);

      expect(errorOf(await call('link_doc', { ref: world.tasks.deleted.ref, doc: doc.ref, idempotencyKey: 'inv-k1' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('link_doc', { ref: task.ref, doc: 'DOC-999', idempotencyKey: 'inv-k2' })).details).toEqual({ resource: 'doc' });
      expect(errorOf(await call('unlink_doc', { ref: world.tasks.deleted.ref, linkId: nothing, idempotencyKey: 'inv-k3' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('unlink_doc', { ref: task.ref, linkId: nothing, idempotencyKey: 'inv-k4' })).details).toEqual({ resource: 'link' });
      expect(errorOf(await call('list_references', { ref: 'TASK-999' })).details).toEqual({ resource: 'task' });
      expect(errorOf(await call('list_references', { ref: 'DOC-999' })).details).toEqual({ resource: 'doc' });
      const docLinked = structured(await call('link_doc', { ref: task.ref, doc: doc.ref, idempotencyKey: 'inv-k5' }), LinkDocToolOutput);
      expect(structured(await call('list_references', { ref: task.ref }), ListReferencesToolOutput)).toMatchObject({ total: 1, items: [{ item: { ref: doc.ref }, linkId: docLinked.link.id }] });
      structured(await call('unlink_doc', { ref: task.ref, linkId: docLinked.link.id, idempotencyKey: 'inv-k6' }), UnlinkDocToolOutput);
      const docLinkWrites = (await core.listTaskActivity(world.fx.ctx, task.id, {})).items.filter((entry) => entry.detail?.kind === 'link' && entry.detail.otherKind === 'doc');
      expect(docLinkWrites.map((entry) => [entry.operation, entry.actor.id])).toEqual([
        ['add_link', agentActorId],
        ['remove_link', agentActorId],
      ]);

      const created = await core.getTask(world.fx.ctx, task.id);
      expect(created.workspaceId).toBe(world.fx.workspaceId);
      expect(created.authorActorId).toBe(agentActorId);
      expect(created.authorActorId).not.toBe(world.stranger.fx.actorId);
      expect((await core.getHierarchy(world.fx.ctx)).spaces.map((candidate) => candidate.id)).toContain(space.id);
      expect((await core.getHierarchy(world.stranger.fx.ctx)).spaces.map((candidate) => candidate.id)).not.toContain(space.id);
    });

    expect(new Set(replies.map((entry) => entry.tool))).toEqual(new Set(MCP_TOOL_NAMES.filter((name) => !IMPORT_TOOLS.includes(name))));
    for (const { reply } of replies) {
      expect(traceOf(reply)).toMatch(/^[0-9a-f]{32}$/);
      expect(jsonOf(reply)).toContain(traceOf(reply));
    }
    expect((await taskState(testDb.db, world.stranger.fx.workspaceId, world.stranger.task.id)).title).toBe(`Secret foreign ${KEYWORD}`);
  });

  it('[mcp:tool-invariants] the size limit applies to all reads: no response exceeds it, and it always advances', async () => {
    const reader = await newReadToken(core, world, testDb, undefined);
    const hugeDescription = 'word '.repeat(3000);
    const huge = await createTaskViaCore(testDb.db, { workspaceId: world.fx.workspaceId, actorId: world.fx.actorId, listId: world.listDirect, title: `Giant ${KEYWORD}`, descriptionMd: hugeDescription });

    await withClient(tightApi.mcpUrl, reader.token, async (mcp) => {
      const replies = [
        await mcp.call('search', { q: KEYWORD, limit: 50 }),
        await mcp.call('list_tasks', { listId: world.listDirect, limit: 100 }),
        await mcp.call('get_item', { id: huge.id }),
        await mcp.call('find_tasks', { limit: 100 }),
      ];
      for (const reply of replies) expect(tokensOf(reply)).toBeLessThanOrEqual(700);
      const [search, list, item, finder] = replies;
      if (search === undefined || list === undefined || item === undefined || finder === undefined) throw new Error('a response is missing');
      expect(structured(search, SearchToolOutput).nextCursor).not.toBeNull();
      expect(structured(list, ListTasksToolOutput).nextCursor).not.toBeNull();
      expect(structured(item, GetItemToolOutput).nextCursor).not.toBeNull();
      expect(structured(finder, FindTasksToolOutput).nextCursor).not.toBeNull();
    });
  });

  it('[mcp:tool-invariants] a token from another workspace only sees its own', async () => {
    const strangerRead = (
      await issueConnection(core, world.stranger.fx.ctx, { name: 'Reader of other workspace', scopes: [], places: [{ kind: 'workspace' }] }, clock.now())
    ).token;

    await withClient(api.mcpUrl, strangerRead, async (mcp) => {
      const found = structured(await mcp.call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items;
      expect(found.map((hit) => hit.id)).toEqual([world.stranger.task.id]);
      expect(errorOf(await mcp.call('get_item', { id: world.tasks.direct[0]?.id })).code).toBe('not_found');
      expect(errorOf(await mcp.call('list_tasks', { listId: world.listDirect })).code).toBe('not_found');
    });
  });

  it('[mcp:tool-invariants] root in the token: space, folder or list cut search, get_item and list_tasks, and what is outside behaves as nonexistent', async () => {
    const { direct, inFolder, inOtherSpace } = world.tasks;
    const firstDirect = direct[0];
    if (firstDirect === undefined) throw new Error('the test world needs a direct task');
    const visibleBy = async (root: { kind: 'space' | 'folder' | 'list'; id: string }) => {
      const { token } = await newReadToken(core, world, testDb, root);
      return withClient(api.mcpUrl, token, async (mcp) => {
        const hits = structured(await mcp.call('search', { q: KEYWORD, limit: 50 }), SearchToolOutput).items;
        const probe = async (task: { id: string }) => (await mcp.call('get_item', { id: task.id })).isError !== true;
        const lists = async (listId: string) => (await mcp.call('list_tasks', { listId })).isError !== true;
        return {
          hitLists: new Set(hits.flatMap((hit) => (hit.kind === 'task' ? [hit.listId] : []))),
          hitIds: hits.map((hit) => hit.id),
          readable: [await probe(firstDirect), await probe(inFolder), await probe(inOtherSpace)],
          listable: [await lists(world.listDirect), await lists(world.listInFolder), await lists(world.listInOtherSpace)],
          outside: await mcp.call('get_item', { id: inOtherSpace.id }),
          missing: await mcp.call('get_item', { id: '019a0000-0000-7000-8000-00000000aaaa' }),
          outsideList: await mcp.call('list_tasks', { listId: world.listInOtherSpace }),
        };
      });
    };

    const space = await visibleBy({ kind: 'space', id: world.space });
    expect(space.hitLists).toContain(world.listDirect);
    expect(space.hitLists).toContain(world.listInFolder);
    expect(space.hitLists).not.toContain(world.listInOtherSpace);
    expect(space.hitIds).toEqual(expect.arrayContaining([firstDirect.id, inFolder.id]));
    expect(space.hitIds).not.toContain(inOtherSpace.id);
    expect(space.readable).toEqual([true, true, false]);
    expect(space.listable).toEqual([true, true, false]);
    const [outside, missing] = [errorOf(space.outside), errorOf(space.missing)];
    expect({ code: outside.code, details: outside.details }).toEqual({ code: missing.code, details: missing.details });
    expect(errorOf(space.outsideList).details).toEqual({ resource: 'list' });

    const folder = await visibleBy({ kind: 'folder', id: world.folder });
    expect([...folder.hitLists]).toEqual([world.listInFolder]);
    expect(folder.hitIds).toContain(inFolder.id);
    expect(folder.readable).toEqual([false, true, false]);
    expect(folder.listable).toEqual([false, true, false]);

    const list = await visibleBy({ kind: 'list', id: world.listDirect });
    expect([...list.hitLists]).toEqual([world.listDirect]);
    expect(list.hitIds).toEqual(expect.arrayContaining(direct.map((task) => task.id)));
    expect(list.readable).toEqual([true, false, false]);
    expect(list.listable).toEqual([true, false, false]);

    const everything = await visibleBy({ kind: 'space', id: world.otherSpace });
    expect(everything.hitIds).toEqual([inOtherSpace.id]);
    expect(everything.readable).toEqual([false, false, true]);
  });

  it('[mcp:tool-invariants] search cuts what is outside the root before the limit: limit 1 with the narrow root still finds its item', async () => {
    const { token } = await newReadToken(core, world, testDb, { kind: 'space', id: world.otherSpace });

    await withClient(api.mcpUrl, token, async (mcp) => {
      const page = structured(await mcp.call('search', { q: KEYWORD, limit: 1 }), SearchToolOutput);
      expect(page.items.map((hit) => hit.id)).toEqual([world.tasks.inOtherSpace.id]);
      expect(page.nextCursor).toBeNull();
    });
  });

  it('[mcp:tool-invariants] a write outside the places is refused by the core with the not_found of the destination', async () => {
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'list', id: world.listInFolder } });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const outside = await mcp.call('create_task', { listId: world.listDirect, title: 'Outside the root', idempotencyKey: 'root-1' });
      const inside = await mcp.call('create_task', { listId: world.listInFolder, title: 'Inside the root', idempotencyKey: 'root-2' });
      expect(errorOf(outside)).toMatchObject({ code: 'not_found', details: { resource: 'list' } });
      expect(inside.isError).toBeUndefined();
    });
  });
});

describe('[mcp:add-comment] the agent comments through the real MCP client', () => {
  it('[mcp:add-comment] the comment comes out with id and trace_id, the person reads it with the agent actor and the session, the work period counts 1 comment and the repetition comes with replayed', async () => {
    const { grant, agentActorId } = await newAgentGrant(testDb, world, { now: clock.now() });
    const task = world.tasks.direct[0];
    if (task === undefined) throw new Error('the test world needs a task');
    const args = { taskId: task.id, bodyMd: 'I checked the **script**: the opening is missing.', idempotencyKey: 'comment-mcp' };

    const [first, again] = await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('add_comment', args);
      expect(jsonOf(reply)).toContain(traceOf(reply));
      return [structured(reply, AddCommentToolOutput), structured(await mcp.call('add_comment', args), AddCommentToolOutput)];
    });

    expect(first).toMatchObject({ taskId: task.id, replayed: false });
    expect(first.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(again).toMatchObject({ id: first.id, taskId: task.id, replayed: true });
    const comments = await core.listComments(world.fx.ctx, task.id, {});
    const mine = comments.items.find((entry) => entry.id === first.id);
    expect(mine).toMatchObject({
      bodyMd: args.bodyMd,
      author: { id: agentActorId, kind: 'agent' },
      session: { id: grant.sessionId, name: 'Test connection' },
    });
    expect((await sessionUsage(testDb.db, grant.sessionId)).used.add_comment).toBe(1);
  });
});
