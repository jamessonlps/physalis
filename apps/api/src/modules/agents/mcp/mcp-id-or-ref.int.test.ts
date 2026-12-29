import { AddCommentToolOutput, CreateTaskToolOutput, DocLocation, MoveDocToolOutput, ProposePlanToolOutput, UpdateTaskToolOutput, type TaskOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, createTaskViaCore, newAgentGrant, openTestDb, sessionUsage, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type McpClient, type RunningApi, type ToolReply } from '../../../../test-kit/mcp-kit.ts';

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

const key = () => randomUUID();

async function asAgent<T>(fn: (mcp: McpClient, grant: Awaited<ReturnType<typeof newAgentGrant>>['grant']) => Promise<T>, overrides: Parameters<typeof newAgentGrant>[2] = {}): Promise<T> {
  const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), ...overrides });
  const mcp = await connectClient(api.mcpUrl, grant.token);
  try {
    return await fn(mcp, grant);
  } finally {
    await mcp.close();
  }
}

const task = (title: string, extra: Record<string, unknown> = {}, listId = world.listDirect): Promise<TaskOutput> => createTaskViaCore(testDb.db, { ...world.fx.ctx, listId, title, ...extra });
const read = (id: string) => core.getTask(world.fx.ctx, id);

function shapeOf(reply: ToolReply) {
  const { code, message, details } = errorOf(reply);
  return { code, message, details };
}

const IdRow = z.object({ id: z.uuid() });
async function docOrder(listId: string): Promise<string[]> {
  const { rows } = await testDb.pool.query(
    `SELECT d.item_id AS id FROM docs d JOIN items i ON i.workspace_id = d.workspace_id AND i.id = d.item_id
     WHERE d.workspace_id = $1 AND d.list_id = $2 AND i.archived_at IS NULL AND i.deleted_at IS NULL ORDER BY d.position COLLATE "C", d.item_id`,
    [world.fx.workspaceId, listId],
  );
  return z.array(IdRow).parse(rows).map((row) => row.id);
}

describe('[api:mcp-writes-by-ref] the five tools take the task or the doc by ref, end to end', () => {
  it('[api:mcp-writes-by-ref] update_task by ref updates the task, as by id', async () => {
    const byRef = await task('Updated by ref');
    const byId = await task('Updated by id');
    await asAgent(async (mcp, grant) => {
      const fromRef = structured(
        await mcp.call('update_task', { taskId: byRef.ref, expectedRevision: byRef.revision, changes: { priority: 'urgent', title: 'New title' }, idempotencyKey: key() }),
        UpdateTaskToolOutput,
      );
      const fromId = structured(
        await mcp.call('update_task', { taskId: byId.id, expectedRevision: byId.revision, changes: { priority: 'urgent', title: 'New title' }, idempotencyKey: key() }),
        UpdateTaskToolOutput,
      );

      expect(fromRef).toMatchObject({ id: byRef.id, ref: byRef.ref, revision: byRef.revision + 1, replayed: false });
      expect(fromId).toMatchObject({ id: byId.id, ref: byId.ref, revision: byId.revision + 1, replayed: false });
      expect(await read(byRef.id)).toMatchObject({ title: 'New title', priority: 'urgent', revision: byRef.revision + 1 });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(2);
    });
  });

  it('[api:mcp-writes-by-ref] add_comment by ref writes the comment on the task, as by id', async () => {
    const target = await task('Commented by ref');
    await asAgent(async (mcp) => {
      const byRef = structured(await mcp.call('add_comment', { taskId: target.ref, bodyMd: 'By ref', idempotencyKey: key() }), AddCommentToolOutput);
      const byId = structured(await mcp.call('add_comment', { taskId: target.id, bodyMd: 'By the id', idempotencyKey: key() }), AddCommentToolOutput);

      expect(byRef.taskId).toBe(target.id);
      expect(byId.taskId).toBe(target.id);
      const listed = (await core.listComments(world.fx.ctx, target.id, {})).items;
      expect(listed.map((comment) => comment.bodyMd).sort()).toEqual(['By ref', 'By the id']);
      expect(listed.every((comment) => comment.author.id !== world.fx.actorId)).toBe(true);
      expect((await read(target.id)).revision).toBe(target.revision);
    });
  });

  it('[api:mcp-writes-by-ref] propose_plan with a list that mixes refs and ids proposes the plan with the task ids, in the three kinds', async () => {
    const [one, two, three] = [await task('Plan 1'), await task('Plan 2'), await task('Plan 3')];
    await asAgent(async (mcp, grant) => {
      const archive = structured(await mcp.call('propose_plan', { kind: 'archive', title: 'Archive', taskIds: [one.ref, two.id, three.ref], idempotencyKey: key() }), ProposePlanToolOutput);
      expect(archive.plan.tasks.map((entry) => entry.ref).sort()).toEqual([one.ref, two.ref, three.ref].sort());
      const { rows } = await testDb.pool.query('SELECT kind, operations::text AS operations FROM mutation_plans WHERE id = $1', [archive.plan.id]);
      const stored = z.object({ kind: z.string(), operations: z.string() }).parse(rows[0]);
      expect(stored.kind).toBe('archive');
      expect(stored.operations).not.toContain('TASK-');
      expect(stored.operations).toContain(one.id);
      expect(stored.operations).toContain(two.id);
      expect(stored.operations).toContain(three.id);

      const move = structured(
        await mcp.call('propose_plan', { kind: 'move', title: 'Move', taskIds: [one.ref], toListId: world.listInFolder, idempotencyKey: key() }),
        ProposePlanToolOutput,
      );
      expect(move.plan).toMatchObject({ kind: 'move', operationCount: 1 });
      const bulk = structured(await mcp.call('propose_plan', { kind: 'bulk_update', title: 'Priority', taskIds: [two.ref, three.id], changes: { priority: 'high' }, idempotencyKey: key() }), ProposePlanToolOutput);
      expect(bulk.plan).toMatchObject({ kind: 'bulk_update', operationCount: 2 });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.propose_plan).toBe(3);
      expect((await read(one.id)).archivedAt).toBeNull();
    });
  });

  it('[api:mcp-writes-by-ref] create_task with the parent by ref creates the subtask under that parent, as by id', async () => {
    const parent = await task('Parent by ref');
    await asAgent(async (mcp) => {
      const byRef = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'Child by ref', parentTaskId: parent.ref, idempotencyKey: key() }), CreateTaskToolOutput);
      const byId = structured(await mcp.call('create_task', { listId: world.listDirect, title: 'Child by id', parentTaskId: parent.id, idempotencyKey: key() }), CreateTaskToolOutput);

      expect((await read(byRef.id)).parentTaskId).toBe(parent.id);
      expect((await read(byId.id)).parentTaskId).toBe(parent.id);
      const refused = await mcp.call('create_task', { listId: world.listDirect, title: 'Grandchild', parentTaskId: byRef.ref, idempotencyKey: key() });
      expect(errorOf(refused)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentTaskId'], code: 'parent_is_subtask' }] } });
      const outside = await mcp.call('create_task', { listId: world.listInFolder, title: 'In another list', parentTaskId: parent.ref, idempotencyKey: key() });
      expect(errorOf(outside)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['parentTaskId'], code: 'parent_outside_list' }] } });
    });
  });

  it('[api:mcp-writes-by-ref] move_doc with the neighbors by ref puts the doc in the right place, as by id', async () => {
    const list = (await core.createList(world.fx.ctx, { spaceId: world.space, name: 'Docs by ref' }, key())).response.id;
    const place = DocLocation.parse({ kind: 'list', id: list });
    const doc = async (title: string) => (await core.createDoc(world.fx.ctx, { title, location: place }, key())).response;
    const [d1, d2, d3, x] = [await doc('D1'), await doc('D2'), await doc('D3'), await doc('X')];
    await asAgent(async (mcp) => {
      const between = structured(await mcp.call('move_doc', { doc: x.ref, location: place, beforeDocId: d1.ref, afterDocId: d2.ref, idempotencyKey: key() }), MoveDocToolOutput);
      expect(between).toMatchObject({ id: x.id, ref: x.ref, changed: true });
      expect(await docOrder(list)).toEqual([d1.id, x.id, d2.id, d3.id]);

      await mcp.call('move_doc', { doc: x.id, location: place, beforeDocId: d3.id, idempotencyKey: key() });
      expect(await docOrder(list)).toEqual([d1.id, d2.id, d3.id, x.id]);

      await mcp.call('move_doc', { doc: x.ref, location: place, afterDocId: d1.ref, idempotencyKey: key() });
      expect(await docOrder(list)).toEqual([x.id, d1.id, d2.id, d3.id]);

      const notSibling = await mcp.call('move_doc', { doc: x.ref, location: place, beforeDocId: 'DOC-999999', idempotencyKey: key() });
      expect(errorOf(notSibling)).toMatchObject({ code: 'conflict', details: { reason: 'order' } });
      expect(await docOrder(list)).toEqual([x.id, d1.id, d2.id, d3.id]);
    });
  });

  it('[api:mcp-writes-by-ref] a malformed ref is validation at the path of the field, without writing, for each of the six fields', async () => {
    const target = await task('Target of the bad ref');
    await asAgent(async (mcp, grant) => {
      const issuePath = async (name: string, args: Record<string, unknown>) => {
        const reply = await mcp.call(name, { ...args, idempotencyKey: key() });
        const { code, details } = errorOf(reply);
        return { code, path: z.array(z.object({ path: z.array(z.string()) })).parse(details?.issues)[0]?.path };
      };
      const place = { kind: 'list', id: world.listDirect };
      expect(await issuePath('update_task', { taskId: 'TASK-01', expectedRevision: target.revision, changes: { priority: 'high' } })).toEqual({ code: 'validation', path: ['arguments', 'taskId'] });
      expect(await issuePath('add_comment', { taskId: 'task-1', bodyMd: 'x' })).toEqual({ code: 'validation', path: ['arguments', 'taskId'] });
      expect(await issuePath('propose_plan', { kind: 'archive', title: 'A', taskIds: [target.ref, 'TASK-0'] })).toEqual({ code: 'validation', path: ['arguments', 'taskIds', '1'] });
      expect(await issuePath('create_task', { listId: world.listDirect, title: 'x', parentTaskId: 'DOC-1' })).toEqual({ code: 'validation', path: ['arguments', 'parentTaskId'] });
      expect(await issuePath('move_doc', { doc: 'DOC-1', location: place, beforeDocId: 'TASK-1' })).toEqual({ code: 'validation', path: ['arguments', 'beforeDocId'] });
      expect(await issuePath('move_doc', { doc: 'DOC-1', location: place, afterDocId: 'DOC-0' })).toEqual({ code: 'validation', path: ['arguments', 'afterDocId'] });
      expect((await sessionUsage(testDb.db, grant.sessionId)).used.update_task).toBe(0);
    });
  });
});

describe('[api:mcp-ref-same-outcome] the same outcome with the ref and with the id', () => {
  const setPolicy = (spaceId: string, aiPolicy: 'allowed' | 'local_only') => core.setSpaceAiPolicy(world.fx.ctx, spaceId, { aiPolicy }, key());

  async function bothWays(mcp: McpClient, target: { id: string; ref: string }, call: (locator: string) => { name: string; args: Record<string, unknown> }) {
    const run = (locator: string) => {
      const { name, args } = call(locator);
      return mcp.call(name, { ...args, idempotencyKey: key() });
    };
    return { byRef: await run(target.ref), byId: await run(target.id) };
  }

  it('[api:mcp-ref-same-outcome] a task outside the token root is not_found, the same as one that does not exist, in update_task, add_comment and propose_plan', async () => {
    const outside = await task('Outside the root');
    await asAgent(
      async (mcp) => {
        const calls = [
          (locator: string) => ({ name: 'update_task', args: { taskId: locator, expectedRevision: outside.revision, changes: { priority: 'high' } } }),
          (locator: string) => ({ name: 'add_comment', args: { taskId: locator, bodyMd: 'x' } }),
          (locator: string) => ({ name: 'propose_plan', args: { kind: 'archive', title: 'A', taskIds: [locator] } }),
        ];
        for (const call of calls) {
          const { byRef, byId } = await bothWays(mcp, outside, call);
          expect(shapeOf(byRef)).toEqual(shapeOf(byId));
          expect(errorOf(byRef)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
          const missing = await bothWays(mcp, { id: randomUUID(), ref: 'TASK-999999' }, call);
          expect(shapeOf(missing.byRef)).toEqual(shapeOf(byRef));
          expect(shapeOf(missing.byId)).toEqual(shapeOf(byRef));
        }
      },
      { root: { kind: 'list', id: world.listInFolder } },
    );
  });

  it('[api:mcp-ref-same-outcome] in a "Local only" space, update_task and propose_plan are forbidden and add_comment is not_found, by ref and by id', async () => {
    const hidden = world.tasks.inOtherSpace;
    await setPolicy(world.otherSpace, 'local_only');
    try {
      await asAgent(async (mcp) => {
        const revision = (await read(hidden.id)).revision;
        const update = await bothWays(mcp, hidden, (locator) => ({ name: 'update_task', args: { taskId: locator, expectedRevision: revision, changes: { priority: 'high' } } }));
        expect(shapeOf(update.byRef)).toEqual(shapeOf(update.byId));
        expect(errorOf(update.byRef)).toMatchObject({ code: 'forbidden' });
        const plan = await bothWays(mcp, hidden, (locator) => ({ name: 'propose_plan', args: { kind: 'archive', title: 'A', taskIds: [locator] } }));
        expect(shapeOf(plan.byRef)).toEqual(shapeOf(plan.byId));
        expect(errorOf(plan.byRef)).toMatchObject({ code: 'forbidden' });
        const comment = await bothWays(mcp, hidden, (locator) => ({ name: 'add_comment', args: { taskId: locator, bodyMd: 'x' } }));
        expect(shapeOf(comment.byRef)).toEqual(shapeOf(comment.byId));
        expect(errorOf(comment.byRef)).toMatchObject({ code: 'not_found', details: { resource: 'task' } });
      });
    } finally {
      await setPolicy(world.otherSpace, 'allowed');
    }
  });

  it('[api:mcp-ref-same-outcome] a wrong revision is conflict revision, and an archived task is task_archived, by ref and by id', async () => {
    const target = await task('Review wrong');
    const old = await task('Archived one on the spot');
    await core.archiveTasks(world.fx.ctx, { tasks: [{ taskId: old.id, expectedRevision: old.revision }] }, key());
    await asAgent(async (mcp) => {
      const stale = await bothWays(mcp, target, (locator) => ({ name: 'update_task', args: { taskId: locator, expectedRevision: target.revision + 4, changes: { priority: 'high' } } }));
      expect(shapeOf(stale.byRef)).toEqual(shapeOf(stale.byId));
      expect(errorOf(stale.byRef)).toMatchObject({ code: 'conflict', details: { reason: 'revision' } });

      const comment = await bothWays(mcp, old, (locator) => ({ name: 'add_comment', args: { taskId: locator, bodyMd: 'x' } }));
      expect(shapeOf(comment.byRef)).toEqual(shapeOf(comment.byId));
      expect(errorOf(comment.byRef)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['taskId'], code: 'task_archived' }] } });
      const update = await bothWays(mcp, old, (locator) => ({ name: 'update_task', args: { taskId: locator, expectedRevision: old.revision, changes: { priority: 'high' } } }));
      expect(shapeOf(update.byRef)).toEqual(shapeOf(update.byId));
      expect(errorOf(update.byRef)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['taskId'], code: 'task_archived' }] } });
    });
  });

  it('[api:mcp-ref-same-outcome] a doc that is not a sibling is conflict order by ref and by id, and a doc neighbor outside the token root is no hint of its existence', async () => {
    const list = (await core.createList(world.fx.ctx, { spaceId: world.space, name: 'Docs of the same outcome' }, key())).response.id;
    const place = DocLocation.parse({ kind: 'list', id: list });
    const x = (await core.createDoc(world.fx.ctx, { title: 'X', location: place }, key())).response;
    const elsewhere = (await core.createDoc(world.fx.ctx, { title: 'In other place', location: DocLocation.parse({ kind: 'list', id: world.listInFolder }) }, key())).response;
    await asAgent(async (mcp) => {
      const call = (neighbor: string) => mcp.call('move_doc', { doc: x.ref, location: place, beforeDocId: neighbor, idempotencyKey: key() });
      const byRef = await call(elsewhere.ref);
      const byId = await call(elsewhere.id);
      expect(shapeOf(byRef)).toEqual(shapeOf(byId));
      expect(errorOf(byRef)).toMatchObject({ code: 'conflict', details: { reason: 'order' } });
      expect(shapeOf(await call('DOC-999999'))).toEqual(shapeOf(byRef));
    });
  });
});

describe('[api:mcp-ref-idempotency] the key is the request as it was sent', () => {
  it('[api:mcp-ref-idempotency] the same key with the same ref replays the response, with no new effect or quota; with the id in place of the ref it is conflict idempotency', async () => {
    const target = await task('Repeated by ref');
    const parent = await task('Parent repeated');
    const other = await task('Plan repeated');
    await asAgent(async (mcp, grant) => {
      const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used;

      const update = { taskId: target.ref, expectedRevision: target.revision, changes: { priority: 'urgent' }, idempotencyKey: key() };
      const first = structured(await mcp.call('update_task', update), UpdateTaskToolOutput);
      const again = structured(await mcp.call('update_task', update), UpdateTaskToolOutput);
      expect(first.replayed).toBe(false);
      expect(again).toMatchObject({ id: first.id, revision: first.revision, replayed: true });
      expect((await read(target.id)).revision).toBe(target.revision + 1);
      expect(errorOf(await mcp.call('update_task', { ...update, taskId: target.id }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });

      const comment = { taskId: target.ref, bodyMd: 'Only once', idempotencyKey: key() };
      const written = structured(await mcp.call('add_comment', comment), AddCommentToolOutput);
      expect(structured(await mcp.call('add_comment', comment), AddCommentToolOutput)).toMatchObject({ id: written.id, replayed: true });
      expect((await core.listComments(world.fx.ctx, target.id, {})).items.filter((entry) => entry.bodyMd === 'Only once')).toHaveLength(1);
      expect(errorOf(await mcp.call('add_comment', { ...comment, taskId: target.id }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });

      const create = { listId: world.listDirect, title: 'Child repeated', parentTaskId: parent.ref, idempotencyKey: key() };
      const created = structured(await mcp.call('create_task', create), CreateTaskToolOutput);
      expect(structured(await mcp.call('create_task', create), CreateTaskToolOutput)).toMatchObject({ id: created.id, replayed: true });
      expect(errorOf(await mcp.call('create_task', { ...create, parentTaskId: parent.id }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });

      const plan = { kind: 'archive', title: 'Archive once', taskIds: [other.ref], idempotencyKey: key() };
      const proposed = structured(await mcp.call('propose_plan', plan), ProposePlanToolOutput);
      expect(structured(await mcp.call('propose_plan', plan), ProposePlanToolOutput)).toMatchObject({ plan: { id: proposed.plan.id }, replayed: true });
      expect(errorOf(await mcp.call('propose_plan', { ...plan, taskIds: [other.id] }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });

      const list = (await core.createList(world.fx.ctx, { spaceId: world.space, name: 'Docs of the repeated key' }, key())).response.id;
      const place = DocLocation.parse({ kind: 'list', id: list });
      const doc = async (title: string) => (await core.createDoc(world.fx.ctx, { title, location: place }, key())).response;
      const [d1, d2, x] = [await doc('D1'), await doc('D2'), await doc('X')];
      const move = { doc: x.ref, location: place, beforeDocId: d1.ref, afterDocId: d2.ref, idempotencyKey: key() };
      const moved = structured(await mcp.call('move_doc', move), MoveDocToolOutput);
      expect(moved.changed).toBe(true);
      expect(structured(await mcp.call('move_doc', move), MoveDocToolOutput)).toMatchObject({ id: x.id, changed: true, replayed: true });
      expect(errorOf(await mcp.call('move_doc', { ...move, beforeDocId: d1.id }))).toMatchObject({ code: 'conflict', details: { reason: 'idempotency' } });
      expect(await docOrder(list)).toEqual([d1.id, x.id, d2.id]);

      expect(await used()).toMatchObject({ update_task: 1, add_comment: 1, create_task: 1, propose_plan: 1, move_structure: 1 });
    });
  });
});
