import { activity } from '@physalis/db';
import { activitySessions, createAgentActor, createCoreFixture, endSession, grantAgentSession, holdLock, openTestDb, sessionUsage, waitFor, waitingSessions, type TestDb } from '@physalis/testing';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: Core;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

async function outcomeOf<Response>(promise: Promise<Response>): Promise<{ response: Response } | { error: unknown }> {
  try {
    return { response: await promise };
  } catch (error) {
    if (error instanceof DomainFailure) return { error: error.error };
    if (error instanceof PersistenceError) return { error: { sqlstate: error.code } };
    throw error;
  }
}

async function heldStructure(workspaceId: string, waiting: number) {
  const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${workspaceId}`}::text, 0))`));
  return {
    release: async () => {
      await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= waiting, { timeoutMs: 10_000, description: 'the writes wait for the structure lock' });
      await held.release();
    },
  };
}

async function inOrder<First, Second>(workspaceId: string, first: () => Promise<First>, second: () => Promise<Second>): Promise<[First, Second]> {
  const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${workspaceId}`}::text, 0))`));
  const firstRun = first();
  await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= 1, { timeoutMs: 10_000, description: 'the first write waits for the structure lock' });
  const secondRun = second();
  await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) >= 2, { timeoutMs: 10_000, description: 'the second write waits for the structure lock' });
  await held.release();
  return Promise.all([firstRun, secondRun]);
}

const MoveEntry = z.object({ spaceId: z.uuid(), folderId: z.uuid().nullable() });
async function agentListMoves(workspaceId: string, sessionId: string, listId: string) {
  const rows = await testDb.db
    .select({ before: activity.before, after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, 'move_list'), eq(activity.sessionId, sessionId), isNotNull(activity.after)));
  return rows
    .map((row) => ({ before: MoveEntry.parse(row.before), after: MoveEntry.parse(row.after), id: z.object({ id: z.uuid() }).parse(row.after).id }))
    .filter((row) => row.id === listId)
    .map(({ before, after }) => ({ before, after }));
}

const PlaceRow = z.object({ space_id: z.uuid(), parent: z.uuid().nullable() });
async function placeOf(table: 'folders' | 'lists', id: string) {
  const column = table === 'folders' ? 'parent_folder_id' : 'folder_id';
  const { rows } = await testDb.pool.query(`SELECT space_id, ${column} AS parent FROM ${table} WHERE id = $1`, [id]);
  return PlaceRow.parse(rows[0]);
}

describe('[core:agent-move-concurrency] the agent moves in parallel', () => {
  it('[core:agent-move-concurrency] agent and person move the same list, 8 rounds in both orders: no deadlock, both succeed, the last one wins', async () => {
    for (let round = 0; round < 8; round += 1) {
      const fx = await createCoreFixture(testDb.db, `Workspace for the parallel move ${String(round)}`);
      const other = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, randomUUID())).response.id;
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const held = await heldStructure(fx.workspaceId, 2);
      const agent = () => outcomeOf(core.agentMoveList(grant.ctx, fx.listId, { spaceId: other, folderId: null }, randomUUID()));
      const person = () => outcomeOf(core.moveList(fx.ctx, fx.listId, { spaceId: fx.spaceId, folderId: folder, beforeListId: null, afterListId: null }, randomUUID()));
      const started = round % 2 === 0 ? { agent: agent(), person: person() } : { person: person(), agent: agent() };
      await held.release();
      const [agentOutcome, personOutcome] = await Promise.all([started.agent, started.person]);
      if ('error' in agentOutcome) throw new Error(`the agent move failed: ${JSON.stringify(agentOutcome.error)}`);
      if ('error' in personOutcome) throw new Error(`the person move failed: ${JSON.stringify(personOutcome.error)}`);
      const place = await placeOf('lists', fx.listId);
      expect([`${other}:null`, `${fx.spaceId}:${folder}`]).toContain(`${place.space_id}:${String(place.parent)}`);
    }
  }, 120_000);

  it('[core:agent-move-concurrency] the person moves the folder F to another space while the agent moves the list L out of F: the lock serializes them and the second one reads the new path', async () => {
    for (const personFirst of [true, false, true, false]) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the mother and from the child ${String(personFirst)}`);
      const b = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const f = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Parent' }, randomUUID())).response.id;
      const l = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: f, name: 'Child' }, randomUUID())).response.id;
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const person = () => outcomeOf(core.moveFolder(fx.ctx, f, { spaceId: b, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, randomUUID()));
      const agent = () => outcomeOf(core.agentMoveList(grant.ctx, l, { spaceId: fx.spaceId, folderId: null }, randomUUID()));
      const [personOutcome, agentOutcome] = personFirst
        ? await inOrder(fx.workspaceId, person, agent)
        : await inOrder(fx.workspaceId, agent, person).then(([agentResult, personResult]) => [personResult, agentResult] as const);
      if ('error' in personOutcome) throw new Error(`the person move failed: ${JSON.stringify(personOutcome.error)}`);
      if ('error' in agentOutcome) throw new Error(`the agent move failed: ${JSON.stringify(agentOutcome.error)}`);
      expect(await placeOf('lists', l)).toEqual({ space_id: fx.spaceId, parent: null });
      expect(await placeOf('folders', f)).toEqual({ space_id: b, parent: null });
      expect(await agentListMoves(fx.workspaceId, grant.sessionId, l)).toEqual([
        { before: { spaceId: personFirst ? b : fx.spaceId, folderId: f }, after: { spaceId: fx.spaceId, folderId: null } },
      ]);
    }
  }, 120_000);

  it('[core:agent-move-concurrency] with a connection whose place is the old space, the agent that comes after the person finds the list in the other space: not_found, with nothing written; before the person, it passes', async () => {
    for (const personFirst of [true, false]) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the session in the space, old ${String(personFirst)}`);
      const b = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const f = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Parent' }, randomUUID())).response.id;
      const l = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: f, name: 'Child' }, randomUUID())).response.id;
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, places: [{ kind: 'space', id: fx.spaceId }] });
      const person = () => outcomeOf(core.moveFolder(fx.ctx, f, { spaceId: b, parentFolderId: null, beforeFolderId: null, afterFolderId: null }, randomUUID()));
      const agent = () => outcomeOf(core.agentMoveList(grant.ctx, l, { spaceId: fx.spaceId, folderId: null }, randomUUID()));
      const [personOutcome, agentOutcome] = personFirst
        ? await inOrder(fx.workspaceId, person, agent)
        : await inOrder(fx.workspaceId, agent, person).then(([agentResult, personResult]) => [personResult, agentResult] as const);
      if ('error' in personOutcome) throw new Error(`the person move failed: ${JSON.stringify(personOutcome.error)}`);
      if (personFirst) {
        expect(agentOutcome).toEqual({ error: { kind: 'not_found', resource: 'list' } });
        expect(await placeOf('lists', l)).toEqual({ space_id: b, parent: f });
        expect(await agentListMoves(fx.workspaceId, grant.sessionId, l)).toEqual([]);
        expect((await sessionUsage(testDb.db, grant.sessionId)).used.move_structure).toBe(0);
      } else {
        if ('error' in agentOutcome) throw new Error(`the agent move failed: ${JSON.stringify(agentOutcome.error)}`);
        expect(await placeOf('lists', l)).toEqual({ space_id: fx.spaceId, parent: null });
        expect((await sessionUsage(testDb.db, grant.sessionId)).used.move_structure).toBe(1);
      }
    }
  }, 120_000);

  it('[core:agent-move-concurrency] two agents (two sessions) put F into G and G into F at the same time: one passes and the other is folder_cycle', async () => {
    for (let round = 0; round < 6; round += 1) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the cycle in parallel ${String(round)}`);
      const f = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'F' }, randomUUID())).response.id;
      const g = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'G' }, randomUUID())).response.id;
      const one = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const two = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: (await createAgentActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another agent' })).id });
      const held = await heldStructure(fx.workspaceId, 2);
      const first = () => outcomeOf(core.agentMoveFolder(one.ctx, f, { spaceId: fx.spaceId, parentFolderId: g }, randomUUID()));
      const second = () => outcomeOf(core.agentMoveFolder(two.ctx, g, { spaceId: fx.spaceId, parentFolderId: f }, randomUUID()));
      const started = round % 2 === 0 ? [first(), second()] : [second(), first()];
      await held.release();
      const outcomes = await Promise.all(started);
      const errors = outcomes.flatMap((outcome) => ('error' in outcome ? [outcome.error] : []));
      expect(errors).toEqual([{ kind: 'validation', issues: [{ path: ['parentFolderId'], code: 'folder_cycle' }] }]);
      const used = (await sessionUsage(testDb.db, one.sessionId)).used.move_structure + (await sessionUsage(testDb.db, two.sessionId)).used.move_structure;
      expect(used).toBe(1);
    }
  }, 120_000);

  it('[core:agent-move-concurrency] two parallel calls of the same connection: both move, in one work period', async () => {
    for (let round = 0; round < 6; round += 1) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the moves in parallel ${String(round)}`);
      const other = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Second' }, randomUUID())).response.id;
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      await endSession(core, fx.ctx, grant.sessionId);
      const outcomes = await Promise.all([
        outcomeOf(core.agentMoveList(grant.ctx, fx.listId, { spaceId: other, folderId: null }, randomUUID())),
        outcomeOf(core.agentMoveList(grant.ctx, list, { spaceId: other, folderId: null }, randomUUID())),
      ]);
      expect(outcomes.flatMap((outcome) => ('error' in outcome ? [outcome.error] : []))).toEqual([]);
      const moved = [await placeOf('lists', fx.listId), await placeOf('lists', list)].filter((place) => place.space_id === other);
      expect(moved).toHaveLength(2);
      const sessions = (await activitySessions(testDb.db, fx.workspaceId)).filter((row) => row.operation === 'move_list');
      expect(sessions).toHaveLength(2);
      expect(new Set(sessions.map((row) => row.sessionId)).size).toBe(1);
      expect(sessions[0]?.sessionId).not.toBe(grant.sessionId);
    }
  }, 120_000);
});

describe('[core:undo-moves-concurrency] the undo of a session that moved, in parallel with a move of the same list by another session', () => {
  it('[core:undo-moves-concurrency] 8 rounds in both orders: no deadlock, both succeed; the undo either put the list back before the move (restore) or found it moved (preserve)', async () => {
    for (let round = 0; round < 8; round += 1) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the undo of a move in parallel ${String(round)}`);
      const other = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const third = (await core.createSpace(fx.ctx, { name: 'Third' }, randomUUID())).response.id;
      const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      await core.agentMoveList(first.ctx, fx.listId, { spaceId: other, folderId: null }, randomUUID());
      await endSession(core, fx.ctx, first.sessionId);
      const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const held = await heldStructure(fx.workspaceId, 2);
      const undo = () => outcomeOf(core.undoAgentSession(fx.ctx, first.sessionId, randomUUID()));
      const move = () => outcomeOf(core.agentMoveList(second.ctx, fx.listId, { spaceId: third, folderId: null }, randomUUID()));
      const started = round % 2 === 0 ? { undo: undo(), move: move() } : { move: move(), undo: undo() };
      await held.release();
      const [undoOutcome, moveOutcome] = await Promise.all([started.undo, started.move]);
      if ('error' in undoOutcome) throw new Error(`the undo failed: ${JSON.stringify(undoOutcome.error)}`);
      if ('error' in moveOutcome) throw new Error(`the move failed: ${JSON.stringify(moveOutcome.error)}`);
      const [row] = undoOutcome.response.response.moves;
      expect(['restore', 'preserve']).toContain(row?.effect);
      expect((await placeOf('lists', fx.listId)).space_id).toBe(third);
    }
  }, 120_000);
  it('[core:undo-moves-concurrency] the undo and the person\'s move of the same list, in a fixed order on the structural lock: undo first puts it back and the person moves it on; the person first makes it preserve', async () => {
    for (const undoFirst of [true, false, true, false]) {
      const fx = await createCoreFixture(testDb.db, `Workspace of the undo against the person ${String(undoFirst)}`);
      const other = (await core.createSpace(fx.ctx, { name: 'Another' }, randomUUID())).response.id;
      const third = (await core.createSpace(fx.ctx, { name: 'Third' }, randomUUID())).response.id;
      const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      await core.agentMoveList(first.ctx, fx.listId, { spaceId: other, folderId: null }, randomUUID());
      await endSession(core, fx.ctx, first.sessionId);
      const undo = () => outcomeOf(core.undoAgentSession(fx.ctx, first.sessionId, randomUUID()));
      const person = () => outcomeOf(core.moveList(fx.ctx, fx.listId, { spaceId: third, folderId: null, beforeListId: null, afterListId: null }, randomUUID()));
      const [undoOutcome, personOutcome] = undoFirst
        ? await inOrder(fx.workspaceId, undo, person)
        : await inOrder(fx.workspaceId, person, undo).then(([personResult, undoResult]) => [undoResult, personResult] as const);
      if ('error' in undoOutcome) throw new Error(`the undo failed: ${JSON.stringify(undoOutcome.error)}`);
      if ('error' in personOutcome) throw new Error(`the person move failed: ${JSON.stringify(personOutcome.error)}`);
      const rows = undoOutcome.response.response.moves.map((move) => [move.id, move.effect, move.reason]);
      expect(rows).toEqual([[fx.listId, undoFirst ? 'restore' : 'preserve', undoFirst ? 'changed_by_session' : 'changed_after_session']]);
      expect((await placeOf('lists', fx.listId)).space_id).toBe(third);
    }
  }, 120_000);
});
