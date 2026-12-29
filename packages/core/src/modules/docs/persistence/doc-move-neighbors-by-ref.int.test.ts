import { DocLocation, type ExecutionContextInput } from '@physalis/contracts';
import { activity } from '@physalis/db';
import { createCoreFixture, domainErrorOf, grantAgentSession, openTestDb, sessionUsage, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the neighbors by ref');
});

const key = () => randomUUID();
const grant = () => grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
const IdRow = z.object({ id: z.uuid() });

async function orderOf(listId: string): Promise<string[]> {
  const { rows } = await testDb.pool.query(
    `SELECT d.item_id AS id FROM docs d JOIN items i ON i.workspace_id = d.workspace_id AND i.id = d.item_id
     WHERE d.workspace_id = $1 AND d.list_id = $2 AND i.archived_at IS NULL AND i.deleted_at IS NULL ORDER BY d.position COLLATE "C", d.item_id`,
    [fx.workspaceId, listId],
  );
  return z.array(IdRow).parse(rows).map((row) => row.id);
}

async function world() {
  const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Destination of the docs' }, key())).response.id;
  const other = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Source of the doc' }, key())).response.id;
  const doc = async (title: string, listId: string) => (await core.createDoc(fx.ctx, { title, location: DocLocation.parse({ kind: 'list', id: listId }) }, key())).response;
  const [d1, d2, d3] = [await doc('D1', list), await doc('D2', list), await doc('D3', list)];
  const x = await doc('X', other);
  return { list, other, d1, d2, d3, x, here: DocLocation.parse({ kind: 'list', id: list }) };
}

const move = (ctx: AgentGrant['ctx'] | ExecutionContextInput, doc: string, input: { location: DocLocation; beforeDocId?: string | null; afterDocId?: string | null }, idempotencyKey = key()) =>
  core.agentMoveDoc(ctx, doc, input, idempotencyKey);

describe('[core:move-doc-neighbors-by-ref] the neighbors of the agent\'s move_doc by id or by ref', () => {
  it('[core:move-doc-neighbors-by-ref] the doc goes where the ref neighbors say: after one, before one, between two, mixing ids and refs', async () => {
    const w = await world();
    const agent = await grant();

    await move(agent.ctx, w.x.ref, { location: w.here, beforeDocId: w.d1.ref });
    expect(await orderOf(w.list)).toEqual([w.d1.id, w.x.id, w.d2.id, w.d3.id]);

    await move(agent.ctx, w.x.id, { location: w.here, afterDocId: w.d1.ref });
    expect(await orderOf(w.list)).toEqual([w.x.id, w.d1.id, w.d2.id, w.d3.id]);

    const between = await move(agent.ctx, w.x.ref, { location: w.here, beforeDocId: w.d2.id, afterDocId: w.d3.ref });
    expect(between.response).toMatchObject({ id: w.x.id, ref: w.x.ref, changed: true });
    expect(await orderOf(w.list)).toEqual([w.d1.id, w.d2.id, w.x.id, w.d3.id]);

    await move(agent.ctx, w.x.ref, { location: w.here, beforeDocId: w.d3.ref, afterDocId: null });
    expect(await orderOf(w.list)).toEqual([w.d1.id, w.d2.id, w.d3.id, w.x.id]);
  });

  it('[core:move-doc-neighbors-by-ref] the ref and the id put the doc in the same place, with the same activity and the same quota', async () => {
    const byRef = await world();
    const agent = await grant();
    await move(agent.ctx, byRef.x.id, { location: byRef.here, beforeDocId: byRef.d2.ref, afterDocId: byRef.d3.ref });
    const refOrder = await orderOf(byRef.list);

    const byId = await world();
    await move(agent.ctx, byId.x.id, { location: byId.here, beforeDocId: byId.d2.id, afterDocId: byId.d3.id });
    const idOrder = await orderOf(byId.list);

    const index = (order: string[], id: string) => order.indexOf(id);
    expect(index(refOrder, byRef.x.id)).toBe(index(idOrder, byId.x.id));
    expect(index(refOrder, byRef.x.id)).toBe(2);
    const activities = await testDb.db
      .select({ operation: activity.operation, sessionId: activity.sessionId, revision: activity.revision, before: activity.before, after: activity.after, itemId: activity.itemId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'move_doc')));
    expect(activities).toHaveLength(2);
    expect(activities.map((entry) => entry.sessionId)).toEqual([agent.sessionId, agent.sessionId]);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.move_structure).toBe(2);
  });

  it('[core:move-doc-neighbors-by-ref] a ref that is not a sibling in the destination is conflict order, as an id is: nonexistent, in the trash, archived, in another list', async () => {
    const w = await world();
    const agent = await grant();
    const trashed = (await core.createDoc(fx.ctx, { title: 'In the trash', location: w.here }, key())).response;
    await core.deleteDoc(fx.ctx, trashed.id, key());
    const archived = (await core.createDoc(fx.ctx, { title: 'Archived', location: w.here }, key())).response;
    await core.archiveDoc(fx.ctx, archived.id, key());
    const elsewhere = (await core.createDoc(fx.ctx, { title: 'In other place', location: DocLocation.parse({ kind: 'list', id: w.other }) }, key())).response;
    const before = await orderOf(w.list);

    const neighbors = [{ id: randomUUID(), ref: 'DOC-999999' }, trashed, archived, elsewhere];
    for (const neighbor of neighbors) {
      for (const field of ['beforeDocId', 'afterDocId'] as const) {
        const byId = await domainErrorOf(move(agent.ctx, w.x.ref, { location: w.here, [field]: neighbor.id }));
        const byRef = await domainErrorOf(move(agent.ctx, w.x.ref, { location: w.here, [field]: neighbor.ref }));
        expect(byRef).toEqual(byId);
        expect(byRef).toEqual({ kind: 'conflict', reason: 'order' });
      }
    }
    expect(await orderOf(w.list)).toEqual(before);
    expect((await sessionUsage(testDb.db, agent.sessionId)).used.move_structure).toBe(0);
  });

  it('[core:move-doc-neighbors-by-ref] the doc itself, the same neighbor twice and neighbors out of order are conflict order by ref, as by id', async () => {
    const w = await world();
    const agent = await grant();
    await move(agent.ctx, w.x.id, { location: w.here });
    const cases = [
      { before: w.x.ref, after: null, same: { beforeDocId: w.x.id } },
      { before: w.d1.ref, after: w.d1.ref, same: { beforeDocId: w.d1.id, afterDocId: w.d1.id } },
      { before: w.d3.ref, after: w.d1.ref, same: { beforeDocId: w.d3.id, afterDocId: w.d1.id } },
    ];
    for (const entry of cases) {
      const byRef = await domainErrorOf(move(agent.ctx, w.x.ref, { location: w.here, beforeDocId: entry.before, afterDocId: entry.after }));
      const byId = await domainErrorOf(move(agent.ctx, w.x.ref, { location: w.here, ...entry.same }));
      expect(byRef).toEqual({ kind: 'conflict', reason: 'order' });
      expect(byId).toEqual(byRef);
    }
  });

  it('[core:move-doc-neighbors-by-ref] the same place and order change nothing; the same key with the same refs replays, with the id in the place of a ref it is another request', async () => {
    const w = await world();
    const agent = await grant();
    const idempotencyKey = key();
    const request = { location: w.here, beforeDocId: w.d1.ref };
    const first = await move(agent.ctx, w.x.ref, request, idempotencyKey);
    expect(first).toMatchObject({ replayed: false, response: { changed: true } });
    expect(await move(agent.ctx, w.x.ref, request, idempotencyKey)).toEqual({ response: first.response, replayed: true });
    expect(await domainErrorOf(move(agent.ctx, w.x.ref, { location: w.here, beforeDocId: w.d1.id }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    const same = await move(agent.ctx, w.x.ref, request);
    expect(same.response.changed).toBe(false);
  });

  it('[core:move-doc-neighbors-by-ref] the person\'s move keeps the ids only (the neighbors are ids on its path)', async () => {
    const w = await world();
    const moved = await core.moveDoc(fx.ctx, w.x.ref, { location: w.here, beforeDocId: w.d1.id, afterDocId: null }, key());
    expect(moved.response).toMatchObject({ id: w.x.id, ref: w.x.ref });
    expect(await orderOf(w.list)).toEqual([w.d1.id, w.x.id, w.d2.id, w.d3.id]);
  });
});
