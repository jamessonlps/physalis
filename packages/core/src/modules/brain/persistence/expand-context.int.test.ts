import { CONTEXT_NODES_MAX, forbidden, notFound, type ExecutionContextInput, type ExpandContextInput } from '@physalis/contracts';
import { links, lists, spaces } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import {
  createCoreFixture,
  createLink,
  createList,
  createSpace,
  domainErrorOf,
  insertFileRow,
  insertTaskRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { and, eq } from 'drizzle-orm';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ContextScope } from '../domain/context-expansion.ts';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { expandContext } from './expand-context.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Context workspace');
  exporter.reset();
});

const key = () => `k-${randomUUID()}`;
const EVERYTHING: ContextScope = { visible: (candidates) => Promise.resolve(new Set(candidates.map((candidate) => candidate.id))) };

async function newTask(title = 'Task', descriptionMd = '', listId = fx.listId) {
  return (await core.createTask(fx.ctx, { listId, title, descriptionMd }, key())).response;
}

async function newDoc(title: string, contentMd = '', spaceId = fx.spaceId) {
  return (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: spaceId }, contentMd }, key())).response;
}

type Item = { id: string; ref: string };
const manual = (kind: 'blocks' | 'related', from: Item, to: Item) =>
  createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from.id, toItemId: to.id, kind, authorActorId: fx.actorId });
const mention = (from: Item, to: Item, category: 'extracted' | 'inferred' = 'extracted') =>
  createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: from.id, toItemId: to.id, kind: 'mentions', category });

async function newestFirst(...ordered: Item[]) {
  for (const [index, item] of ordered.entries()) {
    await testDb.pool.query("UPDATE items SET updated_at = '2026-11-10T12:00:00Z'::timestamptz - make_interval(mins => $1) WHERE id = $2", [index, item.id]);
  }
}

const expand = (input: ExpandContextInput, scope: ContextScope = EVERYTHING, ctx: ExecutionContextInput = fx.ctx) => expandContext(testDb.db, ctx, input, scope);
const shape = (result: Awaited<ReturnType<typeof expand>>) =>
  result.neighbors.map((neighbor) => [neighbor.depth, neighbor.from, neighbor.relation, neighbor.node.ref, neighbor.category]);

async function scopeLike(visibleLists: ReadonlySet<string> | null): Promise<ContextScope> {
  const localOnlyLists = await testDb.db
    .select({ id: lists.id })
    .from(lists)
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .where(and(eq(lists.workspaceId, fx.workspaceId), eq(spaces.aiPolicy, 'local_only')));
  const hiddenLists = new Set(localOnlyLists.map((list) => list.id));
  const hiddenSpaces = new Set((await core.getAiPolicies(fx.ctx)).spaces.filter((space) => space.aiPolicy === 'local_only').map((space) => space.spaceId));
  return {
    visible: (candidates) =>
      Promise.resolve(
        new Set(
          candidates
            .filter((candidate) => {
              if (candidate.kind === 'task') return !hiddenLists.has(candidate.listId) && (visibleLists === null || visibleLists.has(candidate.listId));
              return candidate.location.kind !== 'space' || !hiddenSpaces.has(candidate.location.id);
            })
            .map((candidate) => candidate.id),
        ),
      ),
  };
}

describe('[core:expanded-context] the context expansion', () => {
  it('[core:expanded-context] depth 1: the center with the excerpt and the status group, and the neighbors in order, with each edge\'s category', async () => {
    const center = await newTask('Center', '# Plan\n\nDo **everything** with [calm](https://x.test).');
    const [blocker, related, mentioned, mentionedBy, doc] = [await newTask('Blocks'), await newTask('Related'), await newTask('Cited'), await newTask('Cites'), await newDoc('Cited doc', 'Doc text')];
    await manual('blocks', blocker, center);
    await manual('related', center, related);
    await mention(center, mentioned, 'inferred');
    await mention(center, doc);
    await mention(mentionedBy, center);
    await newestFirst(mentioned, doc, blocker, related, mentionedBy);

    const result = await expand({ ref: center.ref });
    expect(result.center).toEqual({ id: center.id, ref: center.ref, kind: 'task', title: 'Center', excerpt: 'Plan Do everything with calm.', statusGroup: 'not_started' });
    expect(shape(result)).toEqual([
      [1, center.ref, 'blocked_by', blocker.ref, 'manual'],
      [1, center.ref, 'related', related.ref, 'manual'],
      [1, center.ref, 'mentions', mentioned.ref, 'inferred'],
      [1, center.ref, 'mentions', doc.ref, 'extracted'],
      [1, center.ref, 'mentioned_by', mentionedBy.ref, 'extracted'],
    ]);
    expect(result.omitted).toBe(0);
    const docNode = result.neighbors.find((neighbor) => neighbor.node.ref === doc.ref)?.node;
    expect(docNode).toEqual({ id: doc.id, ref: doc.ref, kind: 'doc', title: 'Cited doc', excerpt: 'Doc text', statusGroup: null });
  });

  it('[core:expanded-context] the center can be a doc, and the relation filter applies', async () => {
    const doc = await newDoc('Center doc', 'Text');
    const [a, b] = [await newTask('A'), await newTask('B')];
    await mention(doc, a);
    await mention(b, doc);
    const all = await expand({ ref: doc.ref });
    expect(all.center).toMatchObject({ ref: doc.ref, kind: 'doc', statusGroup: null });
    expect(shape(all)).toEqual([
      [1, doc.ref, 'mentions', a.ref, 'extracted'],
      [1, doc.ref, 'mentioned_by', b.ref, 'extracted'],
    ]);
    expect(shape(await expand({ ref: doc.ref, relations: ['mentioned_by', 'mentioned_by'] }))).toEqual([[1, doc.ref, 'mentioned_by', b.ref, 'extracted']]);
  });

  it('[core:expanded-context] depth 2: the neighbors of the neighbors, with the node they came from, and a node reached by both paths appears once, at the lower level', async () => {
    const [center, left, right, far, both] = [await newTask('Center'), await newTask('Left'), await newTask('Right'), await newTask('Far'), await newTask('Two paths')];
    await mention(center, left);
    await manual('related', center, right);
    await mention(left, far);
    await mention(left, both);
    await mention(right, both);
    await mention(center, both);
    await newestFirst(left, both, right, far);

    const deep = await expand({ ref: center.ref, depth: 2 });
    expect(shape(deep)).toEqual([
      [1, center.ref, 'related', right.ref, 'manual'],
      [1, center.ref, 'mentions', left.ref, 'extracted'],
      [1, center.ref, 'mentions', both.ref, 'extracted'],
      [2, left.ref, 'mentions', far.ref, 'extracted'],
    ]);
    expect(new Set(deep.neighbors.map((neighbor) => neighbor.node.id)).size).toBe(deep.neighbors.length);
    expect(shape(await expand({ ref: center.ref, depth: 1 })).filter((row) => row[0] === 2)).toEqual([]);
    expect(deep.omitted).toBe(0);
  });

  it('[core:expanded-context] the limit applies per origin node and omitted counts what was left out; the cut order is by relevance', async () => {
    const center = await newTask('Center');
    const targets = [];
    for (let index = 0; index < 5; index += 1) targets.push(await newTask(`Neighbor ${String(index)}`));
    for (const target of targets) await mention(center, target);
    const first = targets[0];
    if (first === undefined) throw new Error('no neighbors');
    const second = await newTask('Second level 1');
    const third = await newTask('Second level 2');
    await mention(first, second);
    await mention(first, third);
    await newestFirst(...targets);

    const result = await expand({ ref: center.ref, depth: 2, limit: 2 });
    expect(result.neighbors.filter((neighbor) => neighbor.depth === 1)).toHaveLength(2);
    expect(result.neighbors.filter((neighbor) => neighbor.depth === 2).length).toBeLessThanOrEqual(2);
    expect(result.neighbors.length + result.omitted).toBe(7);
    const wide = await expand({ ref: center.ref, limit: 25 });
    expect(wide.neighbors).toHaveLength(5);
    expect(wide.omitted).toBe(0);
  });

  it('[core:expanded-context] the 60-node cap applies to the whole expansion', async () => {
    const center = await newTask('Center');
    const children: Item[] = [];
    const insert = async (title: string, ref: string) =>
      (await insertTaskRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, listId: fx.listId, statusId: fx.statusIds.notStarted, title, ref })).item;
    const rows = [];
    for (let index = 0; index < 25; index += 1) children.push(await insert(`Child ${String(index)}`, `TASK-${String(500 + index)}`));
    for (const child of children) rows.push({ workspaceId: fx.workspaceId, fromItemId: center.id, toItemId: child.id, kind: 'mentions' as const, category: 'extracted' as const, transformVersion: 'v1', traceId: '0123456789abcdef0123456789abcdef', sourceRevision: 1 });
    for (const [index, child] of children.entries()) {
      for (let leaf = 0; leaf < 2; leaf += 1) {
        const grandchild = await insert(`Grandchild ${String(index)}-${String(leaf)}`, `TASK-${String(1000 + index * 2 + leaf)}`);
        rows.push({ workspaceId: fx.workspaceId, fromItemId: child.id, toItemId: grandchild.id, kind: 'mentions' as const, category: 'extracted' as const, transformVersion: 'v1', traceId: '0123456789abcdef0123456789abcdef', sourceRevision: 1 });
      }
    }
    await testDb.db.insert(links).values(rows);

    const result = await expand({ ref: center.ref, depth: 2, limit: 25 });
    expect(result.neighbors).toHaveLength(CONTEXT_NODES_MAX);
    expect(result.neighbors.filter((neighbor) => neighbor.depth === 1)).toHaveLength(25);
    expect(result.neighbors.filter((neighbor) => neighbor.depth === 2)).toHaveLength(CONTEXT_NODES_MAX - 25);
    expect(result.omitted).toBe(25 + 50 - CONTEXT_NODES_MAX);
  }, 120_000);

  it('[core:expanded-context] a nonexistent, deleted, archived, other-workspace or out-of-scope center gives the same not_found, task for TASK-n and doc for DOC-n', async () => {
    const [gone, archived, hidden] = [await newTask('Deleted one'), await newTask('Archived one'), await newTask('Out of range')];
    const [goneDoc, archivedDoc, hiddenDoc] = [await newDoc('Deleted doc'), await newDoc('Doc archived'), await newDoc('Doc outside')];
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = ANY($1)', [[gone.id, goneDoc.id]]);
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = ANY($1)', [[archived.id, archivedDoc.id]]);
    const other = await createCoreFixture(testDb.db, 'Another workspace of context');
    const foreign = (await core.createTask(other.ctx, { listId: other.listId, title: 'From outside' }, key())).response;
    const nobody: ContextScope = { visible: () => Promise.resolve(new Set<string>()) };

    for (const ref of [gone.ref, archived.ref, 'TASK-987654', foreign.ref]) {
      expect(await domainErrorOf(expand({ ref }))).toEqual(notFound('task'));
    }
    for (const ref of [goneDoc.ref, archivedDoc.ref, 'DOC-987654']) expect(await domainErrorOf(expand({ ref }))).toEqual(notFound('doc'));
    expect(await domainErrorOf(expand({ ref: hidden.ref }, nobody))).toEqual(notFound('task'));
    expect(await domainErrorOf(expand({ ref: hiddenDoc.ref }, nobody))).toEqual(notFound('doc'));
  });

  it('[core:item-locator-by-id] the center by id (a task and a doc, also in upper case) is the center and the neighbors of the ref', async () => {
    const center = await newTask('Center by id', 'Text of the center');
    const doc = await newDoc('Doc by id', 'Text');
    const [near, far] = [await newTask('Neighbor'), await newTask('Distant')];
    await manual('related', center, near);
    await mention(center, doc);
    await mention(doc, far);
    await newestFirst(near, doc, far);

    for (const item of [center, doc]) {
      const byRef = await expand({ ref: item.ref, depth: 2 });
      expect(await expand({ ref: item.id, depth: 2 })).toEqual(byRef);
      expect(await expand({ ref: item.id.toUpperCase(), depth: 2 })).toEqual(byRef);
    }
    expect((await expand({ ref: center.id })).center).toMatchObject({ id: center.id, ref: center.ref, kind: 'task' });
    expect((await expand({ ref: doc.id })).center).toMatchObject({ id: doc.id, ref: doc.ref, kind: 'doc' });
  });

  it('[core:item-locator-by-id] an id that is not a task or a doc in reach is the not_found of a task, never of a doc, and a ref keeps its own resource', async () => {
    const [gone, archived, hidden] = [await newTask('Deleted one by id'), await newTask('Archived one by id'), await newTask('Out of range by id')];
    const [goneDoc, archivedDoc, hiddenDoc] = [await newDoc('Deleted doc by id'), await newDoc('Doc archived by id'), await newDoc('Doc out by id')];
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = ANY($1)', [[gone.id, goneDoc.id]]);
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = ANY($1)', [[archived.id, archivedDoc.id]]);
    const other = await createCoreFixture(testDb.db, 'Another workspace of context by id');
    const foreign = (await core.createTask(other.ctx, { listId: other.listId, title: 'From outside by id' }, key())).response;
    const { item: file } = await insertFileRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'file.pdf', ref: 'FILE-4321', state: 'available', availableAt: new Date(), sizeBytes: 8, sha256: 'a'.repeat(64) });
    const nobody: ContextScope = { visible: () => Promise.resolve(new Set<string>()) };

    for (const id of [gone.id, archived.id, goneDoc.id, archivedDoc.id, foreign.id, file.id, randomUUID()]) {
      expect(await domainErrorOf(expand({ ref: id })), id).toEqual(notFound('task'));
    }
    expect(await domainErrorOf(expand({ ref: hidden.id }, nobody))).toEqual(notFound('task'));
    expect(await domainErrorOf(expand({ ref: hiddenDoc.id }, nobody))).toEqual(notFound('task'));
    expect(await domainErrorOf(expand({ ref: hiddenDoc.ref }, nobody))).toEqual(notFound('doc'));
    expect((await domainErrorOf(expand({ ref: file.ref }))).kind).toBe('validation');
  });

  it('[core:expanded-context] an actor from outside the workspace is forbidden, and a request outside the contract is validation', async () => {
    const center = await newTask('Center');
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(expand({ ref: center.ref }, EVERYTHING, { workspaceId: fx.workspaceId, actorId: other.actorId }))).toEqual(forbidden());
    for (const input of [{ ref: 'task-1' }, { ref: center.ref, depth: 3 }, { ref: center.ref, limit: 0 }, { ref: center.ref, relations: [] }]) {
      expect((await domainErrorOf(expand(input))).kind).toBe('validation');
    }
  });

  it('[core:expanded-context] the graph.expand span carries the depth and the counters, and no content', async () => {
    const [center, visible, secret] = [await newTask('Center secret Chimera', 'Description secret'), await newTask('Visible'), await newTask('Hidden one')];
    await mention(center, visible);
    await mention(center, secret);
    const scope: ContextScope = { visible: (candidates) => Promise.resolve(new Set(candidates.filter((candidate) => candidate.id !== secret.id).map((candidate) => candidate.id))) };
    exporter.reset();

    await expand({ ref: center.ref, depth: 2, limit: 5 }, scope, { ...fx.ctx, sessionId: 'session-1' });

    const spans = exporter.getFinishedSpans().filter((span) => span.name === 'graph.expand');
    expect(spans).toHaveLength(1);
    const [span] = spans;
    expect(span?.attributes).toMatchObject({ workspace_id: fx.workspaceId, session_id: 'session-1', feature: 'brain', 'graph.depth': 2, 'graph.node_count': 1, 'graph.dropped_count': 1 });
    for (const name of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(name), name).toBe(true);
    const everything = JSON.stringify({ attributes: span?.attributes, events: span?.events, links: span?.links, status: span?.status });
    for (const content of ['Chimera', 'secrets', center.ref, visible.ref]) expect(everything).not.toContain(content);
  });
});

describe('[core:graph-private-path-discarded] the path through a node the caller does not see', () => {
  async function path(options: { withOtherPath?: boolean } = {}) {
    const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Private space' });
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id });
    const [a, b, y] = [await newTask('A'), await newTask('B'), await newTask('Y')];
    const x = await newTask('X', '', list.id);
    await manual('blocks', a, x);
    await mention(x, b);
    if (options.withOtherPath === true) {
      await mention(a, y);
      await mention(y, b);
    }
    return { a, b, x, y, spaceId: space.id, listId: list.id };
  }

  it('[core:graph-private-path-discarded] X in a local_only space: neither X nor B through this path, and the limit does not even notice X', async () => {
    const setup = await path();
    await core.setSpaceAiPolicy(fx.ctx, setup.spaceId, { aiPolicy: 'local_only' }, key());
    const scope = await scopeLike(null);
    const result = await expand({ ref: setup.a.ref, depth: 2 }, scope);
    expect(result.neighbors).toEqual([]);
    expect(result.omitted).toBe(0);

    const other = await newTask('Visible');
    await mention(setup.a, other);
    expect(shape(await expand({ ref: setup.a.ref, depth: 2, limit: 1 }, scope))).toEqual([[1, setup.a.ref, 'mentions', other.ref, 'extracted']]);
  });

  it('[core:graph-private-path-discarded] X archived: neither X nor B', async () => {
    const setup = await path();
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: setup.x.id, expectedRevision: 1 }] }, key());
    expect((await expand({ ref: setup.a.ref, depth: 2 })).neighbors).toEqual([]);
  });

  it('[core:graph-private-path-discarded] X outside the token root: neither X nor B; without X\'s list in the root, and with it X and B appear', async () => {
    const setup = await path();
    const root = await scopeLike(new Set([fx.listId]));
    expect((await expand({ ref: setup.a.ref, depth: 2 }, root)).neighbors).toEqual([]);
    const wide = await scopeLike(new Set([fx.listId, setup.listId]));
    expect(shape(await expand({ ref: setup.a.ref, depth: 2 }, wide)).map((row) => row[3])).toEqual([setup.x.ref, setup.b.ref]);
  });

  it('[core:graph-private-path-discarded] with another visible path (A → Y → B), B appears through it, never through X', async () => {
    const setup = await path({ withOtherPath: true });
    const root = await scopeLike(new Set([fx.listId]));
    const result = await expand({ ref: setup.a.ref, depth: 2 }, root);
    expect(shape(result)).toEqual([
      [1, setup.a.ref, 'mentions', setup.y.ref, 'extracted'],
      [2, setup.y.ref, 'mentions', setup.b.ref, 'extracted'],
    ]);
    expect(result.neighbors.map((neighbor) => neighbor.node.ref)).not.toContain(setup.x.ref);
  });

  it('[core:graph-private-path-discarded] a doc in a local_only space also disappears, and what hangs off it', async () => {
    const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Space of private docs' });
    const a = await newTask('A');
    const privateDoc = await newDoc('Private doc', 'text', space.id);
    const behind = await newTask('Behind the private doc');
    await mention(a, privateDoc);
    await mention(privateDoc, behind);
    await core.setSpaceAiPolicy(fx.ctx, space.id, { aiPolicy: 'local_only' }, key());
    const scope = await scopeLike(null);
    expect((await expand({ ref: a.ref, depth: 2 }, scope)).neighbors).toEqual([]);
    expect(await domainErrorOf(expand({ ref: privateDoc.ref }, scope))).toEqual(notFound('doc'));
  });
});
