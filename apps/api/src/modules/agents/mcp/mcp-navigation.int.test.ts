import {
  GetListToolOutput,
  GetSessionToolOutput,
  GetTaskActivityToolOutput,
  GetItemToolOutput,
  ListActorsToolOutput,
  ListCommentsToolOutput,
  ListDocsToolOutput,
  ListHierarchyToolOutput,
  ListTagsToolOutput,
  MCP_TOOL_NAMES,
  UpdateTaskToolOutput,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createAgentActor, createField, endSession, grantAgentSession, openTestDb, type AgentGrant, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, recordingJobQueue, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const NAVIGATION_TOOLS = ['get_session', 'list_hierarchy', 'list_actors', 'list_tags', 'get_list', 'list_docs', 'list_comments', 'get_task_activity'] as const;

const clock = movableClock(new Date());
const key = () => `navigation-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let tightApi: RunningApi;
let world: World;
let grant: AgentGrant;
let personName: string;
let fieldId: string;
let docRefs: string[];

const docRef = (index: number): string => {
  const ref = docRefs[index];
  if (ref === undefined) throw new Error(`no doc ${String(index)}`);
  return ref;
};

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { jobQueue: recordingJobQueue() });
  api = await startApi(core, clock);
  tightApi = await startApi(core, clock, { responseTokenLimit: 900 });
  world = await buildWorld(testDb);
  const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Claude Code' });
  grant = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now: clock.now() });
  personName = (await core.listActors(world.fx.ctx)).items.find((actor) => actor.id === world.fx.actorId)?.name ?? '';
  fieldId = (await createField(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Observation', type: 'text', listIds: [world.listInFolder] })).field.id;
  docRefs = [];
  for (const [title, location] of [
    ['List doc one', { kind: 'list', id: world.listInFolder }],
    ['List doc two', { kind: 'list', id: world.listInFolder }],
    ['Folder doc', { kind: 'folder', id: world.folder }],
    ['Doc from the other space', { kind: 'space', id: world.otherSpace }],
  ] as const) {
    docRefs.push((await core.createDoc(world.fx.ctx, { title, location, contentMd: `Text of the ${title}` }, key())).response.ref);
  }
});

afterAll(async () => {
  await tightApi.close();
  await api.close();
  await testDb.dispose();
});

async function withClient<T>(url: string, token: string, fn: (mcp: McpClient) => Promise<T>): Promise<T> {
  const mcp = await connectClient(url, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

function expectTrace(reply: ToolReply) {
  const traceId = z.object({ trace_id: z.string().regex(/^[0-9a-f]{32}$/) }).parse(reply.structuredContent).trace_id;
  expect(jsonOf(reply).endsWith(`"trace_id":"${traceId}"}`)).toBe(true);
}

const tokensOf = (reply: ToolReply) => Math.ceil(jsonOf(reply).length / 4);

describe('[api:mcp-navigation-http] the eight reads over HTTP', () => {
  it('[api:mcp-navigation-http] the client lists the eight tools after the 21 that existed, all read-only, and the whole list keeps the contract order', async () => {
    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const { tools } = await mcp.client.listTools();

      expect(tools.map((tool) => tool.name)).toEqual([...MCP_TOOL_NAMES]);
      expect(tools.slice(21, 29).map((tool) => tool.name)).toEqual([...NAVIGATION_TOOLS]);
      for (const tool of tools.slice(21, 29)) expect(tool.annotations?.readOnlyHint).toBe(true);
    });
  });

  it('[api:mcp-navigation-http] get_session: who the agent is, the connection with its scopes and places, the person with the time zone (no e-mail), the clock, today and the open period, which moves with a write', async () => {
    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('get_session');
      const view = structured(reply, GetSessionToolOutput);

      expect(view).toMatchObject({
        workspaceId: world.fx.workspaceId,
        agent: { name: 'Claude Code' },
        connection: { id: grant.tokenId, name: 'Test connection', places: [{ kind: 'workspace', path: [] }], expiresAt: null },
        person: { actorId: world.fx.actorId, name: personName, timezone: 'America/Sao_Paulo' },
        now: clock.now().toISOString(),
        period: { id: grant.sessionId },
      });
      expect(view.connection.scopes).toEqual(['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write']);
      expect(view.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(jsonOf(reply)).not.toContain('@');
      expect(jsonOf(reply)).toContain('"name":"Claude Code"');
      expectTrace(reply);

      expect((await mcp.call('create_task', { listId: world.listDirect, title: 'Write in the period', idempotencyKey: key() })).isError).not.toBe(true);
      expect(structured(await mcp.call('get_session'), GetSessionToolOutput).period?.id).toBe(grant.sessionId);
    });
  });

  it('[api:mcp-navigation-http] get_session without a write in the last 30 minutes: period null, and the next write opens a new period without asking anything', async () => {
    const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent without period' });
    const bare = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now: clock.now() });
    await endSession(core, world.fx.ctx, bare.sessionId, clock.now());

    await withClient(api.mcpUrl, bare.token, async (mcp) => {
      const reply = await mcp.call('get_session');

      expect(structured(reply, GetSessionToolOutput).period).toBeNull();
      expect(jsonOf(reply)).toContain('"period":null');
      const { tools } = await mcp.client.listTools();
      expect(tools.find((tool) => tool.name === 'get_session')?.description).toContain('the next write opens one');
      expect((await mcp.call('create_task', { listId: world.listDirect, title: 'Opens a period', idempotencyKey: key() })).isError).not.toBe(true);
      const period = structured(await mcp.call('get_session'), GetSessionToolOutput).period;
      expect(period).not.toBeNull();
      expect(period?.id).not.toBe(bare.sessionId);
    });
  });

  it('[api:mcp-navigation-http] list_hierarchy: the spaces, folders and lists in sidebar order, with the ids that the other tools take', async () => {
    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('list_hierarchy');
      const tree = structured(reply, ListHierarchyToolOutput);

      expect(tree.places).toEqual([{ kind: 'workspace', path: [] }]);
      expect(tree.nextCursor).toBeNull();
      expect(tree.items.map((node) => `${node.kind}:${node.name}`)).toEqual([
        'space:Test space',
        'folder:Releases folder',
        'list:Folder list',
        'list:Test list',
        'space:Another space',
        'list:List of the other space',
      ]);
      expect(tree.items).toContainEqual({ kind: 'list', id: world.listInFolder, name: 'Folder list', spaceId: world.space, folderId: world.folder });
      expect(tree.items).toContainEqual({ kind: 'list', id: world.listDirect, name: 'Test list', spaceId: world.space, folderId: null });
      expectTrace(reply);
      expect((await mcp.call('list_tasks', { listId: world.listInFolder })).isError).not.toBe(true);
    });
  });

  it('[api:mcp-navigation-http] list_actors: the person, the agents and the system actor with the kinds of the MCP, and no e-mail', async () => {
    await testDb.pool.query(`insert into actors (workspace_id, kind, name, system_key) values ($1, 'agent', 'Brain', 'brain')`, [world.fx.workspaceId]);

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('list_actors');
      const { items } = structured(reply, ListActorsToolOutput);

      expect(items).toContainEqual({ id: world.fx.actorId, name: personName, kind: 'person' });
      expect(items).toContainEqual({ id: world.fx.agentActorId, name: 'Test agent', kind: 'agent' });
      expect(items.find((actor) => actor.name === 'Brain')?.kind).toBe('system');
      expect(items[0]?.kind).toBe('person');
      expect(items.at(-1)?.kind).toBe('system');
      expect(jsonOf(reply)).not.toContain('@');
      expectTrace(reply);
    });
  });

  it('[api:mcp-navigation-http] list_tags: id, name and color by name; the name goes in set_task_tags', async () => {
    for (const [name, color] of [['urgent', 'red'], ['Backend', 'blue'], ['api', 'green']] as const) await core.createTag(world.fx.ctx, { name, color }, key());

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('list_tags');
      const { items } = structured(reply, ListTagsToolOutput);

      expect(items.map((tag) => tag.name)).toEqual(['api', 'Backend', 'urgent']);
      expect(items.map((tag) => tag.color)).toEqual(['green', 'blue', 'red']);
      expect(items.every((tag) => !('taskCount' in tag))).toBe(true);
      expectTrace(reply);
    });
  });

  it('[api:mcp-navigation-http] get_list: the path, the statuses and the active fields of the list; the field of another list does not come', async () => {
    await createField(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Only from another list', type: 'text', listIds: [world.listInOtherSpace] });

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const reply = await mcp.call('get_list', { listId: world.listInFolder });
      const detail = structured(reply, GetListToolOutput);

      expect(detail.list).toEqual({ id: world.listInFolder, name: 'Folder list' });
      expect(detail.path).toEqual({ space: { id: world.space, name: 'Test space' }, folders: [{ id: world.folder, name: 'Releases folder' }] });
      expect(detail.statuses.map((status) => status.group)).toEqual(['not_started', 'active', 'closed']);
      expect(detail.fields).toEqual([{ id: fieldId, name: 'Observation', type: 'text', options: [] }]);
      const listed = structured(await mcp.call('list_tasks', { listId: world.listInFolder }), z.object({ statuses: z.array(z.object({ id: z.string(), name: z.string(), group: z.string() })) }));
      expect(detail.statuses).toEqual(listed.statuses);
      expectTrace(reply);

      const direct = structured(await mcp.call('get_list', { listId: world.listDirect }), GetListToolOutput);
      expect(direct.path.folders).toEqual([]);
      expect(direct.fields).toEqual([]);
    });
  });

  it('[api:mcp-navigation-http] list_docs: newest first with the resource address, the location filter and the pages by the core cursor', async () => {
    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const all = await mcp.call('list_docs');
      const { items } = structured(all, ListDocsToolOutput);

      expect(items.map((doc) => doc.ref)).toEqual([...docRefs].reverse());
      expect(items[0]).toMatchObject({ title: 'Doc from the other space', location: { kind: 'space', id: world.otherSpace }, resource: `app://doc/${docRef(3)}` });
      expect(jsonOf(all)).toContain(`"resource":"app://doc/${docRef(3)}"`);
      expect(JSON.stringify(all.structuredContent)).not.toContain('Text of the');
      expectTrace(all);

      const inList = structured(await mcp.call('list_docs', { location: { kind: 'list', id: world.listInFolder } }), ListDocsToolOutput);
      expect(inList.items.map((doc) => doc.ref)).toEqual([docRefs[1], docRefs[0]]);

      const first = structured(await mcp.call('list_docs', { limit: 3 }), ListDocsToolOutput);
      expect(first.items).toHaveLength(3);
      const cursor = z.string().parse(first.nextCursor);
      const second = structured(await mcp.call('list_docs', { limit: 3, cursor }), ListDocsToolOutput);
      expect(second.items.map((doc) => doc.ref)).toEqual([docRefs[0]]);
      expect(second.nextCursor).toBeNull();
      expect((await mcp.readResource(`app://doc/${docRef(0)}`)).text).toContain('Text of the List doc one');
    });
  });

  it('[api:mcp-navigation-http] list_comments: every comment with the whole text, oldest first, by pages; the person and the agent are told apart', async () => {
    const task = world.tasks.direct[0];
    if (task === undefined) throw new Error('no task');
    const long = `${'Comment long for real. '.repeat(40)}End.`;
    await core.addComment(world.fx.ctx, task.id, { bodyMd: long }, key());
    await core.addComment(world.fx.ctx, task.id, { bodyMd: 'Second comment' }, key());

    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      expect((await mcp.call('add_comment', { taskId: task.id, bodyMd: 'Of the agent', idempotencyKey: key() })).isError).not.toBe(true);

      const reply = await mcp.call('list_comments', { ref: task.ref });
      const { items } = structured(reply, ListCommentsToolOutput);

      expect(items.map((comment) => comment.bodyMd)).toEqual([long, 'Second comment', 'Of the agent']);
      expect(items.every((comment) => !comment.truncated)).toBe(true);
      expect(items.map((comment) => comment.author.kind)).toEqual(['user', 'user', 'agent']);
      expect(items[0]?.bodyMd.length).toBeGreaterThan(500);
      expectTrace(reply);

      const page = structured(await mcp.call('list_comments', { ref: task.ref, limit: 2 }), ListCommentsToolOutput);
      expect(page.items).toHaveLength(2);
      const next = structured(await mcp.call('list_comments', { ref: task.ref, limit: 2, cursor: z.string().parse(page.nextCursor) }), ListCommentsToolOutput);
      expect(next.items.map((comment) => comment.bodyMd)).toEqual(['Of the agent']);
      expect(next.nextCursor).toBeNull();
    });
  });

  it('[api:mcp-navigation-http] get_task_activity: the structured history, with the operation, the changes, the actor and the session of the agent', async () => {
    await withClient(api.mcpUrl, grant.token, async (mcp) => {
      const created = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'With history', idempotencyKey: key() }), z.object({ id: z.string(), ref: z.string(), revision: z.number() }));
      structured(await mcp.call('update_task', { taskId: created.id, expectedRevision: created.revision, changes: { priority: 'high' }, idempotencyKey: key() }), UpdateTaskToolOutput);

      const reply = await mcp.call('get_task_activity', { ref: created.ref });
      const { items } = structured(reply, GetTaskActivityToolOutput);

      expect(items.map((entry) => entry.operation)).toEqual(['create_task', 'update_task']);
      expect(items[1]).toMatchObject({
        actor: { id: grant.ctx.actorId, kind: 'agent', name: 'Claude Code' },
        changes: [{ field: 'priority', from: null, to: 'high' }],
        sessionId: grant.sessionId,
      });
      expect(items[1]?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(jsonOf(reply)).toContain('{"field":"priority","from":null,"to":"high"');
      expectTrace(reply);

      const first = structured(await mcp.call('get_task_activity', { ref: created.ref, limit: 1 }), GetTaskActivityToolOutput);
      expect(first.items).toHaveLength(1);
      const second = structured(await mcp.call('get_task_activity', { ref: created.ref, limit: 1, cursor: z.string().parse(first.nextCursor) }), GetTaskActivityToolOutput);
      expect(second.items.map((entry) => entry.operation)).toEqual(['update_task']);
    });
  });
});

describe('[api:mcp-navigation-http] the cut by size and the scope, over HTTP', () => {
  it('[api:mcp-navigation-http] with a tight limit, list_tags and list_hierarchy are cut, advance by at least one and follow nextCursor to the end without repeating', async () => {
    for (let index = 0; index < 50; index += 1) {
      await core.createTag(world.fx.ctx, { name: `tag-${String(index).padStart(2, '0')}-${'x'.repeat(24)}`, color: 'gray' }, key());
    }
    for (let index = 0; index < 20; index += 1) {
      await core.createList(world.fx.ctx, { spaceId: world.space, name: `List long ${String(index).padStart(2, '0')} ${'y'.repeat(40)}` }, key());
    }
    const reader = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Reader of the navigation' })).id, now: clock.now() });

    await withClient(tightApi.mcpUrl, reader.token, async (mcp) => {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const reply = await mcp.call('list_tags', cursor === undefined ? {} : { cursor });
        const page = structured(reply, ListTagsToolOutput);
        expect(tokensOf(reply)).toBeLessThanOrEqual(900);
        expect(page.items.length).toBeGreaterThan(0);
        seen.push(...page.items.map((tag) => tag.id));
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor !== undefined);

      expect(pages).toBeGreaterThan(1);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength((await core.listTags(world.fx.ctx)).items.length);

      const whole = await withClient(api.mcpUrl, reader.token, async (wide) => structured(await wide.call('list_hierarchy'), ListHierarchyToolOutput).items.map((node) => node.id));
      const nodes: string[] = [];
      let hierarchyCursor: string | undefined;
      let hierarchyPages = 0;
      do {
        const reply = await mcp.call('list_hierarchy', hierarchyCursor === undefined ? {} : { cursor: hierarchyCursor });
        const page = structured(reply, ListHierarchyToolOutput);
        expect(tokensOf(reply)).toBeLessThanOrEqual(900);
        nodes.push(...page.items.map((node) => node.id));
        hierarchyCursor = page.nextCursor ?? undefined;
        hierarchyPages += 1;
      } while (hierarchyCursor !== undefined);
      expect(hierarchyPages).toBeGreaterThan(1);
      expect(nodes).toEqual(whole);
    });
  });

  it('[api:mcp-navigation-http] get_task_activity: a description swapped for another comes cut and the response fits even a tight limit', async () => {
    const reader = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent of the description' })).id, now: clock.now() });
    const first = 'first '.repeat(2000);
    const second = 'second '.repeat(2000);

    for (const [url, limit] of [[api.mcpUrl, 8000], [tightApi.mcpUrl, 900]] as const) {
      await withClient(url, reader.token, async (mcp) => {
        const created = structured(await mcp.call('create_task', { listId: world.listDirect, title: `Description long ${String(limit)}`, idempotencyKey: key() }), z.object({ id: z.string(), ref: z.string(), revision: z.number() }));
        const afterFirst = structured(await mcp.call('update_task', { taskId: created.id, expectedRevision: created.revision, changes: { descriptionMd: first }, idempotencyKey: key() }), UpdateTaskToolOutput);
        structured(await mcp.call('update_task', { taskId: created.id, expectedRevision: afterFirst.revision, changes: { descriptionMd: second }, idempotencyKey: key() }), UpdateTaskToolOutput);

        const items: z.output<typeof GetTaskActivityToolOutput>['items'] = [];
        let cursor: string | undefined;
        do {
          const reply = await mcp.call('get_task_activity', cursor === undefined ? { ref: created.ref } : { ref: created.ref, cursor });
          const page = structured(reply, GetTaskActivityToolOutput);
          expect(tokensOf(reply), `limit ${String(limit)}`).toBeLessThanOrEqual(limit);
          items.push(...page.items);
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        const swap = items.find((entry) => entry.changes.some((change) => change.field === 'descriptionMd' && change.from !== null && change.from !== ''));
        expect(swap?.truncated).toBe(true);
        const change = swap?.changes.find((candidate) => candidate.field === 'descriptionMd');
        expect(change?.fromLength).toBe(first.length);
        expect(change?.toLength).toBe(second.length);
        expect(first.startsWith(String(change?.from))).toBe(true);
        expect(String(change?.from).length).toBeLessThanOrEqual(500);
      });
    }
  });

  it('[api:mcp-navigation-http] get_task_activity: a link to a task outside the root or in a "Local only" space shows no ref and no title; a link to a visible task keeps both', async () => {
    const home = world.tasks.inFolder;
    const sibling = (await core.createTask(world.fx.ctx, { listId: world.listInFolder, title: 'Sibling visible of the history' }, key())).response;
    const outside = world.tasks.inOtherSpace;
    const extra = (await core.createTask(world.fx.ctx, { listId: world.listDirect, title: 'Outside the root of the history' }, key())).response;
    await core.createTaskLink(world.fx.ctx, home.id, { relation: 'blocked_by', otherTaskId: sibling.id }, key());
    await core.createTaskLink(world.fx.ctx, home.id, { relation: 'blocked_by', otherTaskId: outside.id }, key());
    await core.createTaskLink(world.fx.ctx, home.id, { relation: 'related', otherTaskId: extra.id }, key());
    const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent of the history' });
    const rooted = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: agent.id, now: clock.now(), root: { kind: 'list', id: world.listInFolder } });
    const wide = await grantAgentSession(testDb.db, { ctx: world.fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent broad of the history' })).id, now: clock.now() });
    const links = (reply: ToolReply) => structured(reply, GetTaskActivityToolOutput).items.flatMap((entry) => (entry.detail?.kind === 'link' ? [entry.detail] : []));

    await withClient(api.mcpUrl, rooted.token, async (mcp) => {
      const reply = await mcp.call('get_task_activity', { ref: home.ref });
      expect(links(reply).map((link) => link.ref ?? '-').sort()).toEqual(['-', '-', sibling.ref].sort());
      const exposed = jsonOf(reply);
      for (const hidden of [outside.ref, outside.id, extra.ref, extra.id, 'Account of the other space', 'Outside the root of the history']) expect(exposed, hidden).not.toContain(hidden);
      expect(jsonOf(reply)).toContain(`"ref":"${sibling.ref}"`);
      expect(links(reply).filter((link) => link.ref === null)).toHaveLength(2);
    });

    await core.setSpaceAiPolicy(world.fx.ctx, world.otherSpace, { aiPolicy: 'local_only' }, key());
    try {
      await withClient(api.mcpUrl, wide.token, async (mcp) => {
        const reply = await mcp.call('get_task_activity', { ref: home.ref });
        expect(links(reply).map((link) => link.ref ?? '-').sort()).toEqual([extra.ref, '-', sibling.ref].sort());
        const exposed = jsonOf(reply);
        for (const hidden of [outside.ref, outside.id, 'Account of the other space']) expect(exposed, hidden).not.toContain(hidden);
      });
    } finally {
      await core.setSpaceAiPolicy(world.fx.ctx, world.otherSpace, { aiPolicy: 'allowed' }, key());
    }
  });

  it('[api:mcp-navigation-http] a connection whose place is a list sees a hierarchy that starts at the list, with the path of names, and does not read the other lists', async () => {
    const agent = await createAgentActor(testDb.db, { workspaceId: world.fx.workspaceId, name: 'Agent of the list' });
    const rooted = await grantAgentSession(testDb.db, {
      ctx: world.fx.ctx,
      agentActorId: agent.id,
      now: clock.now(),
      root: { kind: 'list', id: world.listInFolder },
    });

    await withClient(api.mcpUrl, rooted.token, async (mcp) => {
      const tree = structured(await mcp.call('list_hierarchy'), ListHierarchyToolOutput);
      expect(tree.places).toEqual([{ kind: 'list', id: world.listInFolder, path: ['Test space', 'Releases folder', 'Folder list'] }]);
      expect(tree.items).toEqual([{ kind: 'list', id: world.listInFolder, name: 'Folder list', spaceId: world.space, folderId: world.folder }]);
      expect(structured(await mcp.call('get_session'), GetSessionToolOutput).connection.places).toEqual([{ kind: 'list', id: world.listInFolder, path: ['Test space', 'Releases folder', 'Folder list'] }]);
      expect(structured(await mcp.call('list_docs'), ListDocsToolOutput).items.map((doc) => doc.ref)).toEqual([docRefs[1], docRefs[0]]);
      expect(errorOf(await mcp.call('get_list', { listId: world.listDirect })).code).toBe('not_found');
      const item = structured(await mcp.call('get_item', { ref: world.tasks.inFolder.ref }), GetItemToolOutput);
      expect(item.item.ref).toBe(world.tasks.inFolder.ref);
    });
  });
});
