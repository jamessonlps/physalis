import { DocLocation, type UndoAgentSessionResponse } from '@physalis/contracts';
import { activity, docs, items, lists, spaces } from '@physalis/db';
import { createCoreFixture, endSession, grantAgentSession, holdLock, openTestDb, waitFor, waitingSessions, type TestDb } from '@physalis/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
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

async function scenario(round: number) {
  const fx = await createCoreFixture(testDb.db, `Workspace for undo with renaming ${String(round)}`);
  const space = (await core.createSpace(fx.ctx, { name: 'Home' }, randomUUID())).response.id;
  const list = (await core.createList(fx.ctx, { spaceId: space, name: 'Shopping' }, randomUUID())).response.id;
  const doc = (await core.createDoc(fx.ctx, { title: 'Minutes', location: DocLocation.parse({ kind: 'list', id: list }), contentMd: 'Text.' }, randomUUID())).response;
  const first = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  await core.agentRenameSpace(first.ctx, space, { name: 'New home' }, randomUUID());
  await core.agentRenameList(first.ctx, list, { name: 'Groceries' }, randomUUID());
  await core.agentRenameDoc(first.ctx, doc.id, { title: 'New minutes' }, randomUUID());
  await endSession(core, fx.ctx, first.sessionId);
  const second = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  return { fx, space, list, doc, firstSessionId: first.sessionId, second };
}

const nameOf = async (table: typeof lists | typeof spaces, id: string) => (await testDb.db.select({ name: table.name }).from(table).where(eq(table.id, id)))[0]?.name;

describe('[core:undo-rename-concurrency] the undo of a session and a rename of the same list by another session, in parallel', () => {
  it('[core:undo-rename-concurrency] 12 rounds, in both starting orders and with both held on the list row: no deadlock, both succeed, the last name is the rename\'s and the rest comes back', async () => {
    for (let round = 0; round < 12; round += 1) {
      const { fx, space, list, doc, firstSessionId, second } = await scenario(round);
      const undoWrite = () => outcomeOf<UndoAgentSessionResponse>(core.undoAgentSession(fx.ctx, firstSessionId, `undo-${String(round)}`).then((result) => result.response));
      const renameWrite = () => outcomeOf(core.agentRenameList(second.ctx, list, { name: 'Street market' }, `rename-${String(round)}`));
      const held = round % 2 === 1 ? await holdLock(testDb.db, (tx) => tx.execute(sql`SELECT id FROM lists WHERE id = ${list} FOR NO KEY UPDATE`)) : undefined;
      const undoFirst = Math.floor(round / 2) % 2 === 0;
      const started = undoFirst ? { undo: undoWrite(), rename: renameWrite() } : { rename: renameWrite(), undo: undoWrite() };
      if (held !== undefined) {
        await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === 2, {
          timeoutMs: 10_000,
          description: 'the undo and the rename to wait for the list row',
        });
        await held.release();
      }
      const [undoOutcome, renameOutcome] = await Promise.all([started.undo, started.rename]);

      if ('error' in undoOutcome) throw new Error(`the undo failed: ${JSON.stringify(undoOutcome.error)}`);
      if ('error' in renameOutcome) throw new Error(`the rename failed: ${JSON.stringify(renameOutcome.error)}`);
      expect(await nameOf(lists, list)).toBe('Street market');
      expect(await nameOf(spaces, space)).toBe('Home');
      expect((await testDb.db.select({ title: items.title }).from(items).innerJoin(docs, eq(docs.itemId, items.id)).where(eq(items.id, doc.id)))[0]?.title).toBe('Minutes');
      const listRow = undoOutcome.response.renames.find((rename) => rename.kind === 'list');
      expect(listRow).toBeDefined();
      expect(['restore', 'preserve']).toContain(listRow?.effect);
      const compensations = await testDb.db
        .select({ before: activity.before })
        .from(activity)
        .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'undo_session')));
      const ofList = compensations.filter((entry) => JSON.stringify(entry.before).includes(list));
      expect(ofList).toHaveLength(listRow?.effect === 'restore' ? 1 : 0);
      expect(compensations).toHaveLength(listRow?.effect === 'restore' ? 3 : 2);
      expect(listRow?.detail).toMatchObject({ kind: 'rename', from: 'Shopping' });
      const renames = await testDb.db
        .select({ id: activity.id })
        .from(activity)
        .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'rename_list')));
      expect(renames).toHaveLength(2);
    }
  }, 120_000);
});
