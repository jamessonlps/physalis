import { DocLocation, ExecutionContext, FOLDER_MAX_DEPTH, type ChangeNotification, type UndoAgentSessionPreview } from '@physalis/contracts';
import { activity } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { createAgentActor, createCoreFixture, createTaskViaCore, endSession, grantAgentSession, openTestDb, waitFor, type AgentGrant, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, QUEUE_SCHEMA } from '../../../queue/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { applyMoveBack } from './undo-moves.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_undo_move_failure (workspace_id uuid PRIMARY KEY, node_id text NOT NULL);
    CREATE FUNCTION test_fail_undo_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation = 'undo_session' AND EXISTS (
        SELECT 1 FROM test_undo_move_failure WHERE workspace_id = NEW.workspace_id AND node_id = NEW.before->>'id'
      ) THEN
        RAISE EXCEPTION 'failure triggered in the middle of the moves' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_undo_move_fail BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_undo_move();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Undo moves workspace');
});

afterEach(async () => {
  await testDb.pool.query('DELETE FROM test_undo_move_failure');
});

const key = () => randomUUID();
const open = () => grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });

async function world() {
  const a = (await core.createSpace(fx.ctx, { name: 'Home' }, key())).response.id;
  const b = (await core.createSpace(fx.ctx, { name: 'Work' }, key())).response.id;
  const f = (await core.createFolder(fx.ctx, { spaceId: a, name: 'Construction' }, key())).response.id;
  const g = (await core.createFolder(fx.ctx, { spaceId: a, parentFolderId: f, name: 'Bathroom' }, key())).response.id;
  const lg = (await core.createList(fx.ctx, { spaceId: a, folderId: g, name: 'Tiles' }, key())).response.id;
  const l = (await core.createList(fx.ctx, { spaceId: a, name: 'Shopping' }, key())).response.id;
  const l2 = (await core.createList(fx.ctx, { spaceId: a, name: 'Street market' }, key())).response.id;
  const d = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: l }) }, key())).response;
  return { a, b, f, g, lg, l, l2, d };
}

const Place = z.object({ space_id: z.uuid().nullable(), parent: z.uuid().nullable(), archived: z.boolean() });
async function placeOf(table: 'folders' | 'lists', id: string) {
  const column = table === 'folders' ? 'parent_folder_id' : 'folder_id';
  const { rows } = await testDb.pool.query(`SELECT space_id, ${column} AS parent, archived_at IS NOT NULL AS archived FROM ${table} WHERE id = $1`, [id]);
  return Place.parse(rows[0]);
}
const DocRow = z.object({ space_id: z.uuid().nullable(), folder_id: z.uuid().nullable(), list_id: z.uuid().nullable(), archived: z.boolean() });
async function docOf(id: string) {
  const { rows } = await testDb.pool.query('SELECT d.space_id, d.folder_id, d.list_id, i.archived_at IS NOT NULL AS archived FROM docs d JOIN items i ON i.id = d.item_id WHERE d.item_id = $1', [id]);
  return DocRow.parse(rows[0]);
}
const Id = z.object({ id: z.uuid() });
async function order(table: 'spaces' | 'lists', where: string, value: string): Promise<string[]> {
  const { rows } = await testDb.pool.query(`SELECT id FROM ${table} WHERE ${where} = $1 AND archived_at IS NULL ORDER BY position COLLATE "C", id`, [value]);
  return z.array(Id).parse(rows).map((row) => row.id);
}
const movesOf = (preview: UndoAgentSessionPreview) => preview.moves.map((move) => [move.kind, move.id, move.effect, move.reason]);
const compensations = () =>
  testDb.db
    .select({ actorId: activity.actorId, sessionId: activity.sessionId, compensated: activity.compensatedActivityId, before: activity.before })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session'), isNotNull(activity.compensatedActivityId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));

async function undo(grant: AgentGrant, idempotencyKey: string = key()) {
  const preview = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
  const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, idempotencyKey);
  return { preview, response };
}

describe('[core:agent-move-writes-view] the moves among the writes of the session', () => {
  it('[core:agent-move-writes-view] the four moves with the paths of names of before and after (current names, archived too), the totals, the person\'s move out and a purged doc without a row', async () => {
    const w = await world();
    const grant = await open();
    await core.agentMoveFolder(grant.ctx, w.g, { spaceId: w.b, parentFolderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: w.f }, key());
    await core.agentMoveDoc(grant.ctx, w.d.id, { location: { kind: 'space', id: w.b } }, key());
    await core.agentReorderSpace(grant.ctx, w.b, { afterSpaceId: fx.spaceId }, key());
    const purged = (await core.createDoc(fx.ctx, { title: 'Will vanish', location: DocLocation.parse({ kind: 'space', id: w.a }) }, key())).response;
    await core.agentMoveDoc(grant.ctx, purged.id, { location: { kind: 'list', id: w.l2 } }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.moveList(fx.ctx, w.l2, { spaceId: w.b, folderId: null, beforeListId: null, afterListId: null }, key());
    await core.renameFolder(fx.ctx, w.f, { name: 'Renovations' }, key());
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [w.f]);
    await core.deleteDoc(fx.ctx, purged.id, key());
    await core.purgeTrashedDoc(fx.ctx, purged.id, key());

    const page = await core.listSessionWrites(fx.ctx, grant.sessionId, {});
    const moves = page.items.filter((write) => write.move !== null);
    expect(moves.map((write) => [write.operation, write.move])).toEqual([
      ['reorder_space', { from: null, to: null }],
      ['move_doc', { from: ['Home', 'Renovations', 'Shopping'], to: ['Work'] }],
      ['move_list', { from: ['Home'], to: ['Home', 'Renovations'] }],
      ['move_folder', { from: ['Home', 'Renovations'], to: ['Work'] }],
    ]);
    expect(page.items.every((write) => write.operation !== 'move_doc' || write.target.id !== purged.id)).toBe(true);
    expect(page.totals).toEqual([
      { operation: 'move_doc', count: 1 },
      { operation: 'move_folder', count: 1 },
      { operation: 'move_list', count: 1 },
      { operation: 'reorder_space', count: 1 },
    ]);
  });
});

describe('[core:undo-session-moves] the session undo puts the moves back', () => {
  it('[core:undo-session-moves] the folder with its subtree across spaces, the list, the doc and the space go back to the place and the order, newest first; the preview is the response; the person\'s undo_session points at each move', async () => {
    const w = await world();
    const spacesBefore = await order('spaces', 'workspace_id', fx.workspaceId);
    const listsBefore = await order('lists', 'space_id', w.a);
    const grant = await open();
    await core.agentMoveFolder(grant.ctx, w.g, { spaceId: w.b, parentFolderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: w.g }, key());
    await core.agentMoveDoc(grant.ctx, w.d.id, { location: { kind: 'space', id: w.b } }, key());
    await core.agentReorderSpace(grant.ctx, w.b, { afterSpaceId: fx.spaceId }, key());
    await endSession(core, fx.ctx, grant.sessionId);

    const { preview, response } = await undo(grant);
    expect(response).toEqual(preview);
    expect(movesOf(preview)).toEqual([
      ['space', w.b, 'restore', 'changed_by_session'],
      ['doc', w.d.id, 'restore', 'changed_by_session'],
      ['list', w.l, 'restore', 'changed_by_session'],
      ['folder', w.g, 'restore', 'changed_by_session'],
    ]);
    expect(preview.moves.find((move) => move.kind === 'folder')?.detail).toEqual({ kind: 'move', from: ['Home', 'Construction'], to: ['Work'] });
    expect(preview.moves.find((move) => move.kind === 'space')?.detail).toEqual({ kind: 'move', from: null, to: null });
    expect(await placeOf('folders', w.g)).toEqual({ space_id: w.a, parent: w.f, archived: false });
    expect(await placeOf('lists', w.lg)).toEqual({ space_id: w.a, parent: w.g, archived: false });
    expect(await placeOf('lists', w.l)).toEqual({ space_id: w.a, parent: null, archived: false });
    expect(await docOf(w.d.id)).toEqual({ space_id: null, folder_id: null, list_id: w.l, archived: false });
    expect(await order('spaces', 'workspace_id', fx.workspaceId)).toEqual(spacesBefore);
    expect(await order('lists', 'space_id', w.a)).toEqual(listsBefore);
    const done = await compensations();
    expect(done).toHaveLength(4);
    for (const entry of done) expect(entry).toMatchObject({ actorId: fx.actorId, sessionId: null });
    expect((await core.undoAgentSession(fx.ctx, grant.sessionId, 'another')).response).toMatchObject({ moves: [], alreadyUndone: 4 });
  });

  it('[core:undo-session-moves] moved twice goes back to the first place; A to B to A is not in the plan; the person\'s later move is preserve and a reorder of the siblings is not', async () => {
    const w = await world();
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: w.f }, key());
    await core.agentMoveList(grant.ctx, w.l2, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l2, { spaceId: w.a, folderId: null }, key());
    await core.agentMoveFolder(grant.ctx, w.g, { spaceId: w.b, parentFolderId: null }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.moveFolder(fx.ctx, w.g, { spaceId: w.a, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());
    const sibling = (await core.createList(fx.ctx, { spaceId: w.a, folderId: w.f, name: 'Neighbor' }, key())).response.id;
    await core.moveList(fx.ctx, sibling, { spaceId: w.a, folderId: w.f, beforeListId: null, afterListId: w.l }, key());

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([
      ['folder', w.g, 'preserve', 'changed_after_session'],
      ['list', w.l, 'restore', 'changed_by_session'],
    ]);
    expect(await placeOf('lists', w.l)).toMatchObject({ space_id: w.a, parent: null });
    expect(await placeOf('folders', w.g)).toMatchObject({ space_id: w.a, parent: null });
    const next = await core.previewUndoAgentSession(fx.ctx, grant.sessionId);
    expect(movesOf(next)).toEqual([['folder', w.g, 'preserve', 'changed_after_session']]);
    expect(next.alreadyUndone).toBeGreaterThanOrEqual(1);
  });

  it('[core:undo-session-moves] the old parent moved by the person to another space: back into it; the current parent moved to another space: back too; another session of the agent does not count', async () => {
    const w = await world();
    const other = await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' });
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.lg, { spaceId: w.a, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: w.f }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.agentMoveList(second.ctx, w.l2, { spaceId: w.b, folderId: null }, key());
    await endSession(core, fx.ctx, second.sessionId);
    const third = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: other.id });
    await endSession(core, fx.ctx, third.sessionId);
    await core.moveFolder(fx.ctx, w.f, { spaceId: w.b, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, key());

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([
      ['list', w.l, 'restore', 'changed_by_session'],
      ['list', w.lg, 'restore', 'changed_by_session'],
    ]);
    expect(await placeOf('lists', w.lg)).toMatchObject({ space_id: w.b, parent: w.g });
    expect(await placeOf('lists', w.l)).toMatchObject({ space_id: w.a, parent: null });
    expect(await placeOf('lists', w.l2)).toMatchObject({ space_id: w.b, parent: null });
  });

  it('[core:undo-session-moves] place_gone, policy_changed and would_cycle stay as conflicts and the rest goes back', async () => {
    const w = await world();
    const h = (await core.createFolder(fx.ctx, { spaceId: w.a, name: 'Old' }, key())).response.id;
    const hl = (await core.createList(fx.ctx, { spaceId: w.a, folderId: h, name: 'In the old' }, key())).response.id;
    const grant = await open();
    await core.agentMoveList(grant.ctx, hl, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveFolder(grant.ctx, w.g, { spaceId: w.a, parentFolderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l2, { spaceId: w.b, folderId: null }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [h]);
    await core.moveFolder(fx.ctx, w.f, { spaceId: w.a, parentFolderId: w.g, beforeFolderId: null, afterFolderId: null }, key());
    await core.setSpaceAiPolicy(fx.ctx, w.a, { aiPolicy: 'local_only' }, key());

    const { preview } = await undo(grant);
    expect(Object.fromEntries(preview.moves.map((move) => [move.id, `${move.effect}:${move.reason}`]))).toEqual({
      [w.l2]: 'conflict:policy_changed',
      [w.g]: 'conflict:would_cycle',
      [w.l]: 'conflict:policy_changed',
      [hl]: 'conflict:place_gone',
    });
    expect(await placeOf('lists', w.l)).toMatchObject({ space_id: w.b });
  });

  it('[core:undo-session-moves] too_deep: a folder the session took out of a deep place, whose subtree the person deepened afterwards with an archived folder, stays as a conflict and nothing moves', async () => {
    expect(FOLDER_MAX_DEPTH).toBe(4);
    const w = await world();
    const p2 = (await core.createFolder(fx.ctx, { spaceId: w.a, parentFolderId: w.g, name: 'Level 3' }, key())).response.id;
    const deep = (await core.createFolder(fx.ctx, { spaceId: w.a, parentFolderId: p2, name: 'Level 4' }, key())).response.id;
    const grant = await open();
    await core.agentMoveFolder(grant.ctx, deep, { spaceId: w.a, parentFolderId: null }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    const child = (await core.createFolder(fx.ctx, { spaceId: w.a, parentFolderId: deep, name: 'Archived child' }, key())).response.id;
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [child]);
    const before = await compensations();

    const { preview, response } = await undo(grant);
    expect(response).toEqual(preview);
    expect(movesOf(preview)).toEqual([['folder', deep, 'conflict', 'too_deep']]);
    expect(await placeOf('folders', deep)).toEqual({ space_id: w.a, parent: null, archived: false });
    expect(await placeOf('folders', child)).toEqual({ space_id: w.a, parent: deep, archived: true });
    expect(await compensations()).toEqual(before);
  });

  it('[core:undo-session-moves] the current parent moved by the person inside the same space: the list goes back all the same', async () => {
    const w = await world();
    const h = (await core.createFolder(fx.ctx, { spaceId: w.a, name: 'Other folder' }, key())).response.id;
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: w.f }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.moveFolder(fx.ctx, w.f, { spaceId: w.a, parentFolderId: h, beforeFolderId: null, afterFolderId: null }, key());

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([['list', w.l, 'restore', 'changed_by_session']]);
    expect(await placeOf('lists', w.l)).toEqual({ space_id: w.a, parent: null, archived: false });
    expect(await placeOf('folders', w.f)).toMatchObject({ space_id: w.a, parent: h });
  });

  it('[core:undo-session-moves] a rebalance of the old place between the move and the undo (positions rewritten, no activity) is not preserve: the list goes back to the gap of its old key among the siblings of now, with a new key', async () => {
    const w = await world();
    const l3 = (await core.createList(fx.ctx, { spaceId: w.a, name: 'Groceries' }, key())).response.id;
    const directlyInA = async () => (await order('lists', 'space_id', w.a)).filter((id) => id !== w.lg);
    await core.moveList(fx.ctx, w.l2, { spaceId: w.a, folderId: null, beforeListId: null, afterListId: w.l }, key());
    expect(await directlyInA()).toEqual([w.l2, w.l, l3]);
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await testDb.pool.query(`UPDATE lists SET position = CASE id WHEN $1::uuid THEN 'x0' ELSE 'x1' END WHERE id IN ($1::uuid, $2::uuid)`, [w.l2, l3]);
    const OldKey = z.object({ position: z.string(), before_both: z.boolean() });
    const old = OldKey.parse((await testDb.pool.query('SELECT position, position < $2 COLLATE "C" AS before_both FROM lists WHERE id = $1', [w.l, 'x0'])).rows[0]);
    expect(old.before_both).toBe(true);

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([['list', w.l, 'restore', 'changed_by_session']]);
    expect(await placeOf('lists', w.l)).toEqual({ space_id: w.a, parent: null, archived: false });
    expect(await directlyInA()).toEqual([w.l, w.l2, l3]);
    const now = z.object({ position: z.string() }).parse((await testDb.pool.query('SELECT position FROM lists WHERE id = $1', [w.l])).rows[0]);
    expect(now.position).not.toBe(old.position);
  });

  it('[core:undo-session-moves] created by the session and moved: no move row; the folder it created with an old list moved inside is archived after the list goes back', async () => {
    const w = await world();
    const grant = await open();
    const created = (await core.createFolder(grant.ctx, { spaceId: w.a, name: 'New' }, key())).response.id;
    const createdList = (await core.createList(grant.ctx, { spaceId: w.a, name: 'New list' }, key())).response.id;
    await core.agentMoveList(grant.ctx, createdList, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: created }, key());
    await endSession(core, fx.ctx, grant.sessionId);

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([['list', w.l, 'restore', 'changed_by_session']]);
    expect(preview.containers.map((container) => [container.id, container.effect])).toEqual(expect.arrayContaining([[created, 'archive']]));
    expect(await placeOf('folders', created)).toMatchObject({ archived: true });
    expect(await placeOf('lists', w.l)).toMatchObject({ space_id: w.a, parent: null, archived: false });
  });

  it('[core:undo-session-moves] a doc moved and archived by the session comes back from the archive and to its place; one it restored and then moved goes back to the archive without its move; a purged one has no row', async () => {
    const w = await world();
    const archivedBefore = (await core.createDoc(fx.ctx, { title: 'Archived', location: DocLocation.parse({ kind: 'space', id: w.a }) }, key())).response;
    await core.archiveDoc(fx.ctx, archivedBefore.id, key());
    const purged = (await core.createDoc(fx.ctx, { title: 'Purged', location: DocLocation.parse({ kind: 'space', id: w.a }) }, key())).response;
    const grant = await open();
    await core.agentMoveDoc(grant.ctx, w.d.id, { location: { kind: 'space', id: w.b } }, key());
    await core.agentArchiveDoc(grant.ctx, w.d.id, key());
    await core.agentRestoreDoc(grant.ctx, archivedBefore.id, key());
    await core.agentMoveDoc(grant.ctx, archivedBefore.id, { location: { kind: 'list', id: w.l } }, key());
    await core.agentMoveDoc(grant.ctx, purged.id, { location: { kind: 'list', id: w.l } }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.deleteDoc(fx.ctx, purged.id, key());
    await core.purgeTrashedDoc(fx.ctx, purged.id, key());

    const { preview } = await undo(grant);
    expect(movesOf(preview)).toEqual([['doc', w.d.id, 'restore', 'changed_by_session']]);
    expect(await docOf(w.d.id)).toEqual({ space_id: null, folder_id: null, list_id: w.l, archived: false });
    expect(await docOf(archivedBefore.id)).toMatchObject({ archived: true });
  });

  it('[core:undo-session-moves] moved twice, undone and asked again with another key: alreadyUndone 1 and no row; an old stored response without moves reads as empty', async () => {
    const w = await world();
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.a, folderId: w.f }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.undoAgentSession(fx.ctx, grant.sessionId, 'first');
    expect((await core.undoAgentSession(fx.ctx, grant.sessionId, 'second')).response).toMatchObject({ moves: [], alreadyUndone: 1 });
    await testDb.pool.query(`UPDATE idempotency_keys SET response = response - 'moves' WHERE workspace_id = $1 AND key = 'first'`, [fx.workspaceId]);
    const again = await core.undoAgentSession(fx.ctx, grant.sessionId, 'first');
    expect(again).toMatchObject({ replayed: true, response: { moves: [] } });
  });
});

describe('[core:undo-session-moves] what the undo of the moves sends out', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  let boss: PgBoss;
  let indexed: Core;

  beforeAll(async () => {
    trace.setGlobalTracerProvider(provider);
    boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
    boss.on('error', () => undefined);
    await boss.start();
    indexed = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
  });

  afterAll(async () => {
    await boss.stop({ graceful: false, close: true });
    await provider.shutdown();
    trace.disable();
  });

  const clearJobs = () => testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
  async function queued(): Promise<string[]> {
    const result = await testDb.pool.query<{ key: string }>(`SELECT singleton_key AS key FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created'`);
    return result.rows.map((row) => row.key).sort();
  }
  const undoSpanKeys = () =>
    exporter
      .getFinishedSpans()
      .filter((span) => span.name === SPAN_NAMES.sessionUndo)
      .map((span) => Object.keys(span.attributes).sort());

  it('[core:undo-session-moves] the list put back across spaces reindexes its live task and its doc, each compensation reaches the change feed, and the undo span carries the same attributes as without moves', async () => {
    const w = await world();
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: w.l, title: 'Lives in Shopping' });
    const plain = await open();
    await indexed.agentRenameList(plain.ctx, w.l2, { name: 'Street market' }, key());
    await endSession(indexed, fx.ctx, plain.sessionId);
    exporter.reset();
    await indexed.undoAgentSession(fx.ctx, plain.sessionId, key());
    const [withoutMoves] = undoSpanKeys();

    const grant = await open();
    await indexed.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await endSession(indexed, fx.ctx, grant.sessionId);
    await clearJobs();
    exporter.reset();
    const received: ChangeNotification[] = [];
    const unsubscribe = await indexed.changes.subscribe((signal) => {
      if (signal.type === 'change') received.push(signal.change);
    });
    try {
      const { response } = await indexed.undoAgentSession(fx.ctx, grant.sessionId, key());
      expect(movesOf(response)).toEqual([['list', w.l, 'restore', 'changed_by_session']]);
      expect(await queued()).toEqual([task.id, w.d.id].sort());
      const moved = await testDb.db
        .select({ id: activity.id })
        .from(activity)
        .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.sessionId, grant.sessionId), eq(activity.operation, 'move_list')));
      expect(moved).toHaveLength(1);
      const ids = (
        await testDb.db
          .select({ id: activity.id })
          .from(activity)
          .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session'), eq(activity.compensatedActivityId, String(moved[0]?.id))))
      ).map((row) => row.id);
      expect(ids).toHaveLength(1);
      await waitFor(() => received.some((change) => change.kind === 'activity' && ids.includes(change.id)), { timeoutMs: 15_000, description: 'the move compensation notice' });
    } finally {
      unsubscribe();
    }
    const [withMoves] = undoSpanKeys();
    expect(withoutMoves).toEqual(expect.arrayContaining(['workspace_id', 'session_id', 'undo.restore_count']));
    expect(withMoves).toEqual(withoutMoves);
    expect(withMoves?.some((name) => name.includes('move'))).toBe(false);
  });
});

describe('[core:undo-session-moves] the shared piece that puts a move back', () => {
  it('[core:undo-session-moves] a planned move whose node already sits there changes nothing and writes no activity; one with no request does not even look', async () => {
    const w = await world();
    const { rows } = await testDb.pool.query('SELECT position FROM lists WHERE id = $1', [w.l2]);
    const position = z.object({ position: z.string() }).parse(rows[0]).position;
    const planned = {
      kind: 'list',
      id: w.l2,
      ref: null,
      name: 'Street market',
      effect: 'restore',
      reason: 'changed_by_session',
      from: null,
      to: null,
      compensatedActivityId: randomUUID(),
      request: { place: { kind: 'space', id: w.a, spaceId: w.a }, position },
    } as const;
    const options = { operation: 'undo_session', compensatedActivityId: planned.compensatedActivityId, indexing: null, traceId: null };
    const ctx = ExecutionContext.parse(fx.ctx);
    expect(await testDb.db.transaction((tx) => applyMoveBack(tx, ctx, planned, options))).toBe(false);
    expect(await testDb.db.transaction((tx) => applyMoveBack(tx, ctx, { ...planned, effect: 'preserve', reason: 'changed_after_session', request: null }, options))).toBe(false);
    expect(await compensations()).toEqual([]);
  });
});

describe('[core:undo-moves-rollback] a failure in the middle of the moves', () => {
  it('[core:undo-moves-rollback] a failure on the compensation of a folder (no item_id) writes nothing, and the same key undoes later', async () => {
    const w = await world();
    const grant = await open();
    await core.agentMoveList(grant.ctx, w.l, { spaceId: w.b, folderId: null }, key());
    await core.agentMoveFolder(grant.ctx, w.g, { spaceId: w.b, parentFolderId: null }, key());
    await core.agentMoveDoc(grant.ctx, w.d.id, { location: { kind: 'folder', id: w.f } }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    const snapshot = async () => ({ g: await placeOf('folders', w.g), l: await placeOf('lists', w.l), d: await docOf(w.d.id), undone: await compensations() });
    const before = await snapshot();
    await testDb.pool.query('INSERT INTO test_undo_move_failure (workspace_id, node_id) VALUES ($1, $2)', [fx.workspaceId, w.g]);

    const failure = await core.undoAgentSession(fx.ctx, grant.sessionId, 'will-fail').then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(await snapshot()).toEqual(before);

    await testDb.pool.query('DELETE FROM test_undo_move_failure');
    const { response } = await core.undoAgentSession(fx.ctx, grant.sessionId, 'will-fail');
    expect(response.moves.map((move) => move.effect)).toEqual(['restore', 'restore', 'restore']);
    expect(await placeOf('folders', w.g)).toMatchObject({ space_id: w.a, parent: w.f });
  });
});
