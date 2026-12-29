import { links } from '@physalis/db';
import { createCoreFixture, createFolder, createLink, createList, insertTaskRow, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { findGraphNode, GRAPH_EDGES_PER_NODE_MAX, neighborsOf } from './graph-reader.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Graph workspace');
});

const key = () => `k-${randomUUID()}`;
const ALL = ['blocks', 'blocked_by', 'related', 'mentions', 'mentioned_by'] as const;

async function newTask(title = 'Task', descriptionMd = '') {
  return (await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd }, key())).response;
}

async function newDoc(title: string, contentMd = '', location: { kind: 'space' | 'folder' | 'list'; id: string } = { kind: 'space', id: fx.spaceId }) {
  return (await core.createDoc(fx.ctx, { title, location, contentMd }, key())).response;
}

const manual = (kind: 'blocks' | 'related', from: { id: string }, to: { id: string }) =>
  createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from.id, toItemId: to.id, kind, authorActorId: fx.actorId });
const mention = (from: { id: string }, to: { id: string }, category: 'extracted' | 'inferred' = 'extracted') =>
  createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from.id, toItemId: to.id, kind: 'mentions', category });

async function seenFrom(origin: { id: string }, relations: readonly (typeof ALL)[number][] = ALL) {
  const edges = await neighborsOf(testDb.db, fx.workspaceId, [origin.id], { relations });
  return edges.map((edge) => [edge.relation, edge.node.ref, edge.category]);
}

describe('[core:graph-filtered-read] the GraphReader by relation and direction', () => {
  it('[core:graph-filtered-read] each edge becomes the relation from the node\'s point of view: blocks and blocked_by, related on both sides, mentions and mentioned_by', async () => {
    const [a, b, c, d] = [await newTask('A'), await newTask('B'), await newTask('C'), await newDoc('D')];
    await manual('blocks', a, b);
    await manual('related', a, c);
    await mention(a, d);

    expect(await seenFrom(a)).toEqual([
      ['blocks', b.ref, 'manual'],
      ['related', c.ref, 'manual'],
      ['mentions', d.ref, 'extracted'],
    ]);
    expect(await seenFrom(b)).toEqual([['blocked_by', a.ref, 'manual']]);
    expect(await seenFrom(c)).toEqual([['related', a.ref, 'manual']]);
    expect(await seenFrom(d)).toEqual([['mentioned_by', a.ref, 'extracted']]);
  });

  it('[core:graph-filtered-read] the inferred mention gets in; blocks, related or a mention of another category do not', async () => {
    const [a, b, c] = [await newTask('A'), await newTask('B'), await newTask('C')];
    await mention(a, b, 'inferred');
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: c.id, kind: 'related', category: 'inferred' });
    await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: c.id, kind: 'blocks', category: 'extracted' });
    expect(await seenFrom(a)).toEqual([['mentions', b.ref, 'inferred']]);
  });

  it('[core:graph-filtered-read] the relation filter applies; with no relation or no node, nothing', async () => {
    const [a, b, c] = [await newTask('A'), await newTask('B'), await newTask('C')];
    await manual('blocks', a, b);
    await mention(c, a);
    expect(await seenFrom(a, ['mentioned_by'])).toEqual([['mentioned_by', c.ref, 'extracted']]);
    expect(await seenFrom(a, ['blocks', 'blocked_by'])).toEqual([['blocks', b.ref, 'manual']]);
    expect(await seenFrom(a, [])).toEqual([]);
    expect(await neighborsOf(testDb.db, fx.workspaceId, [], { relations: ALL })).toEqual([]);
  });

  it('[core:graph-filtered-read] several nodes at once come back grouped by origin, one query per level', async () => {
    const [a, b, c] = [await newTask('A'), await newTask('B'), await newTask('C')];
    await manual('blocks', a, b);
    await mention(b, c);
    const edges = await neighborsOf(testDb.db, fx.workspaceId, [a.id, b.id], { relations: ALL });
    expect(edges.map((edge) => [edge.originId === a.id ? 'A' : 'B', edge.relation, edge.node.ref])).toEqual(
      [
        [a.id, 'A', 'blocks', b.ref],
        [b.id, 'B', 'blocked_by', a.ref],
        [b.id, 'B', 'mentions', c.ref],
      ]
        .sort((x, y) => String(x[0]).localeCompare(String(y[0])) || 0)
        .map(([, ...rest]) => rest),
    );
  });

  it('[core:graph-filtered-read] deleted, archived, and a starting node that is archived or deleted are left out', async () => {
    const [a, gone, hidden, kept] = [await newTask('A'), await newTask('Deleted one'), await newTask('Archived one'), await newTask('Visible')];
    const goneDoc = await newDoc('Deleted doc');
    const hiddenDoc = await newDoc('Doc archived');
    for (const other of [gone, hidden, kept, goneDoc, hiddenDoc]) await manual('related', a, other);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = ANY($1)', [[gone.id, goneDoc.id]]);
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = ANY($1)', [[hidden.id, hiddenDoc.id]]);
    expect(await seenFrom(a)).toEqual([['related', kept.ref, 'manual']]);

    expect(await seenFrom(hidden)).toEqual([]);
    expect(await seenFrom(gone)).toEqual([]);
  });

  it('[core:graph-filtered-read] another workspace sees nothing: the node and the edges belong to the query\'s workspace', async () => {
    const [a, b] = [await newTask('A'), await newTask('B')];
    await manual('blocks', a, b);
    const other = await createCoreFixture(testDb.db, 'Another workspace of the graph');
    expect(await neighborsOf(testDb.db, other.workspaceId, [a.id, b.id], { relations: ALL })).toEqual([]);
    expect(await findGraphNode(testDb.db, other.workspaceId, a.ref)).toBeNull();
    expect((await findGraphNode(testDb.db, fx.workspaceId, a.ref))?.id).toBe(a.id);
  });

  it('[core:graph-filtered-read] the order is by relevance and is stable: relation, most recent update, ref number and id', async () => {
    const origin = await newTask('Source');
    const [mentioned, old, recent, tiedLow, tiedHigh] = [await newTask('M'), await newTask('Old'), await newTask('New'), await newTask('Tie 1'), await newTask('Tie 2')];
    await mention(origin, mentioned);
    await manual('related', origin, old);
    await manual('related', origin, recent);
    await manual('related', origin, tiedLow);
    await manual('related', origin, tiedHigh);
    await testDb.pool.query("UPDATE items SET updated_at = '2026-01-01T00:00:00Z' WHERE id = ANY($1)", [[old.id, tiedLow.id, tiedHigh.id]]);
    await testDb.pool.query("UPDATE items SET updated_at = '2026-06-01T00:00:00Z' WHERE id = $1", [recent.id]);
    const expected = [
      ['related', recent.ref, 'manual'],
      ['related', old.ref, 'manual'],
      ['related', tiedLow.ref, 'manual'],
      ['related', tiedHigh.ref, 'manual'],
      ['mentions', mentioned.ref, 'extracted'],
    ];
    expect(await seenFrom(origin)).toEqual(expected);
    expect(await seenFrom(origin)).toEqual(expected);
  });

  it('[core:graph-filtered-read] each node brings its type, status group, text and place: the task\'s list and space, or the doc\'s folder or list', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id });
    const origin = await newTask('Source');
    const task = await newTask('Task neighbor', 'Description **of the** neighbor');
    const inSpace = await newDoc('In the space', 'Text in the space');
    const inFolder = await newDoc('In the folder', 'Text in the folder', { kind: 'folder', id: folder.id });
    const inList = await newDoc('In the list', 'Text in the list', { kind: 'list', id: list.id });
    for (const other of [task, inSpace, inFolder, inList]) await mention(origin, other);

    const edges = await neighborsOf(testDb.db, fx.workspaceId, [origin.id], { relations: ALL });
    const byRef = new Map(edges.map((edge) => [edge.node.ref, edge.node]));
    expect(byRef.get(task.ref)).toMatchObject({ title: 'Task neighbor', text: 'Description **of the** neighbor', statusGroup: 'not_started', place: { kind: 'task', listId: fx.listId } });
    expect(byRef.get(inSpace.ref)).toMatchObject({ title: 'In the space', text: 'Text in the space', statusGroup: null, place: { kind: 'doc', location: { kind: 'space', id: fx.spaceId } } });
    expect(byRef.get(inFolder.ref)?.place).toEqual({ kind: 'doc', location: { kind: 'folder', id: folder.id } });
    expect(byRef.get(inList.ref)?.place).toEqual({ kind: 'doc', location: { kind: 'list', id: list.id } });
    expect(byRef.get(task.ref)?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
  });

  it('[core:graph-filtered-read] the text comes up cut (the excerpt is only the start)', async () => {
    const origin = await newTask('Source');
    const long = await newTask('Long', 'x'.repeat(5000));
    await mention(origin, long);
    const [edge] = await neighborsOf(testDb.db, fx.workspaceId, [origin.id], { relations: ALL });
    expect(edge?.node.text).toHaveLength(600);
  });

  it('[core:graph-filtered-read] reads at most 500 edges per node, the best placed ones, and the next node does not lose its own', async () => {
    const origin = await newTask('Source');
    const other = await newTask('Other source');
    const extra = 3;
    const rows = [];
    for (let index = 0; index < GRAPH_EDGES_PER_NODE_MAX + extra; index += 1) {
      const { item } = await insertTaskRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, listId: fx.listId, statusId: fx.statusIds.notStarted, title: `Neighbor ${String(index)}`, ref: `TASK-${String(1000 + index)}` });
      rows.push({ workspaceId: fx.workspaceId, fromItemId: origin.id, toItemId: item.id, kind: 'mentions' as const, category: 'extracted' as const, transformVersion: 'v1', traceId: '0123456789abcdef0123456789abcdef', sourceRevision: 1 });
    }
    await testDb.db.insert(links).values(rows);
    await mention(other, origin);
    const edges = await neighborsOf(testDb.db, fx.workspaceId, [origin.id, other.id], { relations: ALL });
    const fromOrigin = edges.filter((edge) => edge.originId === origin.id);
    expect(fromOrigin).toHaveLength(GRAPH_EDGES_PER_NODE_MAX);
    expect(edges.filter((edge) => edge.originId === other.id)).toHaveLength(1);
    const numbers = fromOrigin.map((edge) => Number(edge.node.ref.split('-')[1]));
    expect(Math.max(...numbers)).toBeLessThan(1000 + GRAPH_EDGES_PER_NODE_MAX + extra);
    expect(new Set(numbers).size).toBe(GRAPH_EDGES_PER_NODE_MAX);
  }, 120_000);
});
