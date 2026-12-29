import { GetContextToolOutput, GetItemDocResult, GetItemToolOutput, type AgentRootInput } from '@physalis/contracts';
import { createCore, extractLinks, type ApiCore } from '@physalis/core';
import { buildWorld, createChecklist, createLink, newReadToken, openTestDb, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, jsonOf, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let tightApi: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  tightApi = await startApi(core, clock, { responseTokenLimit: 900 });
});

afterAll(async () => {
  await tightApi.close();
  await api.close();
  await testDb.dispose();
});

beforeEach(async () => {
  world = await buildWorld(testDb);
});

const key = () => `k-${randomUUID()}`;

async function withToken<T>(root: AgentRootInput | undefined, fn: (mcp: McpClient) => Promise<T>, url = api.mcpUrl): Promise<T> {
  const { token } = await newReadToken(core, world, testDb, root);
  const mcp = await connectClient(url, token);
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}

type Item = { id: string; ref: string };
const link = (kind: 'blocks' | 'related' | 'mentions', from: Item, to: Item, category: 'manual' | 'extracted' = kind === 'mentions' ? 'extracted' : 'manual') =>
  createLink(testDb.db, { workspaceId: world.fx.workspaceId, fromItemId: from.id, toItemId: to.id, kind, category, authorActorId: world.fx.actorId });

const contextOf = (reply: ToolReply) => structured(reply, GetContextToolOutput);
const refsOf = (reply: ToolReply) => contextOf(reply).neighbors.map((neighbor) => neighbor.node.ref);
const shapeOf = (reply: ToolReply) => {
  const { code, message, details } = errorOf(reply);
  return { code, message, details };
};
const setPolicy = (spaceId: string, aiPolicy: 'allowed' | 'local_only') => core.setSpaceAiPolicy(world.fx.ctx, spaceId, { aiPolicy }, key());

describe('[mcp:context-by-real-core] get_context through the real MCP', () => {
  it('[mcp:context-by-real-core] the text becomes an extracted link and appears on both sides; the manual and the extracted relation coexist, each with its own category', async () => {
    const [a, b] = world.tasks.direct;
    if (a === undefined || b === undefined) throw new Error('the world needs two direct tasks');
    const doc = (await core.createDoc(world.fx.ctx, { title: 'Plan of the world', location: { kind: 'space', id: world.space }, contentMd: `Details ${a.ref}.` }, key())).response;
    await core.updateTask(world.fx.ctx, { taskId: a.id, expectedRevision: 1, changes: { descriptionMd: `Depends on ${b.ref} and on ${doc.ref}.` } }, key());
    await extractLinks(testDb.db, world.fx.workspaceId, a.id);
    await extractLinks(testDb.db, world.fx.workspaceId, doc.id);
    await link('blocks', a, b);

    await withToken(undefined, async (mcp) => {
      const fromA = await mcp.call('get_context', { ref: a.ref });
      expect(contextOf(fromA).center).toMatchObject({ id: a.id, ref: a.ref, kind: 'task', statusGroup: 'not_started' });
      expect(contextOf(fromA).neighbors.map((neighbor) => [neighbor.relation, neighbor.node.ref, neighbor.category])).toEqual([
        ['blocks', b.ref, 'manual'],
        ['mentions', doc.ref, 'extracted'],
      ]);
      expect(jsonOf(fromA)).toContain('"relation":"blocks"');
      expect(contextOf(fromA).truncated).toBe(false);

      const fromDoc = await mcp.call('get_context', { ref: doc.ref });
      expect(contextOf(fromDoc).center).toMatchObject({ ref: doc.ref, kind: 'doc', statusGroup: null, excerpt: `Details ${a.ref}.` });
      expect(refsOf(fromDoc)).toContain(a.ref);

      const onlyMentions = await mcp.call('get_context', { ref: a.ref, relations: ['mentions'] });
      expect(contextOf(onlyMentions).neighbors.map((neighbor) => [neighbor.relation, neighbor.node.ref]).sort()).toEqual([['mentions', b.ref], ['mentions', doc.ref]].sort());
    });
  });

  it('[mcp:context-by-real-core] the token root cuts the neighborhood: what is outside disappears, and a center outside the root is the same not_found as a nonexistent one', async () => {
    const [inside] = world.tasks.direct;
    if (inside === undefined) throw new Error('the world needs a direct task');
    const { inFolder, inOtherSpace } = world.tasks;
    await link('related', inside, inFolder);
    await link('mentions', inside, inOtherSpace);

    await withToken({ kind: 'space', id: world.otherSpace }, async (mcp) => {
      expect(shapeOf(await mcp.call('get_context', { ref: inside.ref }))).toEqual(shapeOf(await mcp.call('get_context', { ref: 'TASK-999999' })));
      expect(errorOf(await mcp.call('get_context', { ref: inside.ref })).details).toEqual({ resource: 'task' });
      expect(refsOf(await mcp.call('get_context', { ref: inOtherSpace.ref }))).toEqual([]);
    });
    await withToken({ kind: 'space', id: world.space }, async (mcp) => {
      expect(refsOf(await mcp.call('get_context', { ref: inside.ref }))).toEqual([inFolder.ref]);
    });
    await withToken({ kind: 'list', id: world.listDirect }, async (mcp) => {
      const reply = await mcp.call('get_context', { ref: inside.ref });
      expect(refsOf(reply)).toEqual([]);
      expect(contextOf(reply).omitted).toBe(0);
    });
    await withToken(undefined, async (mcp) => {
      expect(refsOf(await mcp.call('get_context', { ref: inside.ref })).sort()).toEqual([inFolder.ref, inOtherSpace.ref].sort());
    });
  });

  it('[mcp:context-by-real-core] local-only space: the item disappears, the center gives not_found and the path through it (A → X → B) is discarded; with another visible path, B appears', async () => {
    const [a, b, c] = world.tasks.direct;
    if (a === undefined || b === undefined || c === undefined) throw new Error('the world needs three direct tasks');
    const x = world.tasks.inOtherSpace;
    await link('mentions', a, x);
    await link('mentions', x, b);
    const privateDoc = (await core.createDoc(world.fx.ctx, { title: 'Space doc private', location: { kind: 'space', id: world.otherSpace }, contentMd: 'Text' }, key())).response;
    await link('mentions', a, privateDoc);
    await setPolicy(world.otherSpace, 'local_only');

    await withToken(undefined, async (mcp) => {
      const reply = await mcp.call('get_context', { ref: a.ref, depth: 2 });
      expect(refsOf(reply)).toEqual([]);
      expect(contextOf(reply).omitted).toBe(0);
      expect(shapeOf(await mcp.call('get_context', { ref: x.ref }))).toEqual(shapeOf(await mcp.call('get_context', { ref: 'TASK-999999' })));
      expect(shapeOf(await mcp.call('get_context', { ref: privateDoc.ref }))).toEqual(shapeOf(await mcp.call('get_context', { ref: 'DOC-999999' })));
    });

    await link('mentions', a, c);
    await link('mentions', c, b);
    await withToken(undefined, async (mcp) => {
      const reply = await mcp.call('get_context', { ref: a.ref, depth: 2 });
      expect(contextOf(reply).neighbors.map((neighbor) => [neighbor.depth, neighbor.from, neighbor.node.ref])).toEqual([
        [1, a.ref, c.ref],
        [2, c.ref, b.ref],
      ]);
    });

    await setPolicy(world.otherSpace, 'allowed');
    await withToken(undefined, async (mcp) => {
      expect(refsOf(await mcp.call('get_context', { ref: a.ref, depth: 2 }))).toEqual(expect.arrayContaining([x.ref, privateDoc.ref]));
    });
  });

  it('[mcp:context-by-real-core] another workspace: the ref that only exists there is not_found, like a ref that does not exist anywhere, and nothing from it appears', async () => {
    const stranger = await core.createTask(world.stranger.fx.ctx, { listId: world.stranger.fx.listId, title: "Only the other's", descriptionMd: 'secret-of-the-other' }, key());
    for (let index = 0; index < 8; index += 1) await core.createTask(world.stranger.fx.ctx, { listId: world.stranger.fx.listId, title: `Of the other one ${String(index)}` }, key());
    const refOnlyThere = (await core.createTask(world.stranger.fx.ctx, { listId: world.stranger.fx.listId, title: 'Last of the other' }, key())).response.ref;
    expect(stranger.response.ref).not.toBe(refOnlyThere);
    await withToken(undefined, async (mcp) => {
      const foreign = await mcp.call('get_context', { ref: refOnlyThere });
      expect(shapeOf(foreign)).toEqual(shapeOf(await mcp.call('get_context', { ref: 'TASK-999999' })));
      expect(jsonOf(foreign)).not.toContain('secret-of-the-other');
    });
  });

  it('[mcp:context-by-real-core] the size limit cuts the neighbors at the end: truncated true, omitted adds up the cut, and the response fits', async () => {
    const [center] = world.tasks.direct;
    if (center === undefined) throw new Error('the world needs a direct task');
    for (let index = 0; index < 25; index += 1) {
      const neighbor = (await core.createTask(world.fx.ctx, { listId: world.listDirect, title: `Neighbor ${String(index)} ${'long '.repeat(10)}`, descriptionMd: 'text '.repeat(60) }, key())).response;
      await link('mentions', center, neighbor);
    }

    const whole = await withToken(undefined, async (mcp) => mcp.call('get_context', { ref: center.ref, limit: 25 }));
    expect(contextOf(whole)).toMatchObject({ truncated: false, omitted: 0 });
    expect(contextOf(whole).neighbors).toHaveLength(25);

    const cut = await withToken(undefined, async (mcp) => mcp.call('get_context', { ref: center.ref, limit: 25 }), tightApi.mcpUrl);
    const parsed = contextOf(cut);
    expect(parsed.truncated).toBe(true);
    expect(parsed.neighbors.length).toBeGreaterThan(0);
    expect(parsed.neighbors.length).toBeLessThan(25);
    expect(parsed.omitted).toBe(25 - parsed.neighbors.length);
    expect(parsed.neighbors.map((neighbor) => neighbor.node.ref)).toEqual(contextOf(whole).neighbors.slice(0, parsed.neighbors.length).map((neighbor) => neighbor.node.ref));
    expect(Math.ceil(jsonOf(cut).length / 4)).toBeLessThanOrEqual(900);
  });
});

describe('[mcp:context-by-real-core] get_item with the summary and with DOC-n', () => {
  it('[mcp:context-by-real-core] checklists, comments and manual links in get_item, with the link outside the token root left out of the total', async () => {
    const [task, other] = world.tasks.direct;
    if (task === undefined || other === undefined) throw new Error('the world needs two direct tasks');
    await createChecklist(testDb.db, { workspaceId: world.fx.workspaceId, itemId: task.id, title: 'Before saving', items: [{ text: 'Script', done: true }, { text: 'Camera' }, { text: 'Light', done: false }] });
    for (let index = 1; index <= 7; index += 1) await core.addComment(world.fx.ctx, task.id, { bodyMd: `Comment ${String(index)} ${'x'.repeat(index === 7 ? 700 : 5)}` }, key());
    await core.createTaskLink(world.fx.ctx, task.id, { relation: 'blocks', otherTaskId: other.id }, key());
    await core.createTaskLink(world.fx.ctx, task.id, { relation: 'related', otherTaskId: world.tasks.inOtherSpace.id }, key());
    await link('mentions', task, other);

    await withToken(undefined, async (mcp) => {
      const read = structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput);
      expect(read.checklists).toHaveLength(1);
      expect(read.checklists[0]).toMatchObject({ title: 'Before saving', total: 3, closed: 1 });
      expect(read.checklists[0]?.items.map((item) => [item.text, item.done])).toEqual([['Script', true], ['Camera', false], ['Light', false]]);
      expect(read.comments.total).toBe(7);
      expect(read.comments.latest.map((comment) => comment.bodyMd.slice(0, 9))).toEqual(['Comment 3', 'Comment 4', 'Comment 5', 'Comment 6', 'Comment 7']);
      expect(read.comments.latest.map((comment) => comment.truncated)).toEqual([false, false, false, false, true]);
      expect(Array.from(read.comments.latest[4]?.bodyMd ?? '')).toHaveLength(500);
      expect(read.links.total).toBe(2);
      expect(read.links.items.map((entry) => [entry.relation, entry.task.ref]).sort()).toEqual([['blocks', other.ref], ['related', world.tasks.inOtherSpace.ref]].sort());
    });
    await withToken({ kind: 'space', id: world.space }, async (mcp) => {
      const read = structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput);
      expect(read.links).toMatchObject({ total: 1, items: [{ relation: 'blocks', task: { ref: other.ref } }] });
      expect(read.comments.total).toBe(7);
    });
    await setPolicy(world.otherSpace, 'local_only');
    await withToken(undefined, async (mcp) => {
      expect(structured(await mcp.call('get_item', { ref: task.ref }), GetItemToolOutput).links.total).toBe(1);
    });
  });

  it('[mcp:context-by-real-core] get_item with DOC-n returns the identity and the resource, without the text; outside the root, local-only, archived, deleted and another workspace are not_found', async () => {
    const created = async (location: { kind: 'space'; id: string }, title: string) =>
      (await core.createDoc(world.fx.ctx, { title, location, contentMd: 'secret-text-of-the-doc' }, key())).response;
    const doc = await created({ kind: 'space', id: world.space }, 'Space doc');
    const privateDoc = await created({ kind: 'space', id: world.otherSpace }, 'Doc from the other space');
    const archived = await created({ kind: 'space', id: world.space }, 'Doc archived');
    const gone = await created({ kind: 'space', id: world.space }, 'Deleted doc');
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [gone.id]);
    const strangerDoc = (await core.createDoc(world.stranger.fx.ctx, { title: 'Outside doc', location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'x' }, key())).response;
    for (let index = 0; index < 5; index += 1) await core.createDoc(world.stranger.fx.ctx, { title: `Outside doc ${String(index)}`, location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'x' }, key());
    const lastStrangerDoc = (await core.createDoc(world.stranger.fx.ctx, { title: 'Last from outside', location: { kind: 'space', id: world.stranger.fx.spaceId }, contentMd: 'x' }, key())).response;
    expect(strangerDoc.ref).not.toBe(lastStrangerDoc.ref);

    await withToken(undefined, async (mcp) => {
      const read = await mcp.call('get_item', { ref: doc.ref });
      const parsed = structured(read, GetItemDocResult);
      expect(parsed.doc).toMatchObject({ id: doc.id, ref: doc.ref, title: 'Space doc', location: { kind: 'space', id: world.space }, resource: `app://doc/${doc.ref}` });
      expect(jsonOf(read)).not.toContain('secret-text-of-the-doc');
      expect((await mcp.readResource(parsed.doc.resource)).text).toContain('secret-text-of-the-doc');
      const missing = shapeOf(await mcp.call('get_item', { ref: 'DOC-999999' }));
      for (const hidden of [archived, gone, lastStrangerDoc]) expect(shapeOf(await mcp.call('get_item', { ref: hidden.ref })), hidden.ref).toEqual(missing);
      expect(missing).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
      expect((await mcp.call('get_item', { ref: privateDoc.ref })).isError).not.toBe(true);
    });
    await withToken({ kind: 'space', id: world.space }, async (mcp) => {
      expect(shapeOf(await mcp.call('get_item', { ref: privateDoc.ref }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
      expect((await mcp.call('get_item', { ref: doc.ref })).isError).not.toBe(true);
    });
    await setPolicy(world.otherSpace, 'local_only');
    await withToken(undefined, async (mcp) => {
      expect(shapeOf(await mcp.call('get_item', { ref: privateDoc.ref }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
    });
  });
});
