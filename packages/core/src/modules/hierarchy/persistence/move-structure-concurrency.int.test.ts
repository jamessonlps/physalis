import { FOLDER_MAX_DEPTH, type DomainError } from '@physalis/contracts';
import { createCoreFixture, holdLock, openTestDb, waitFor, waitingSessions, type CoreFixture, type TestDb } from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the concurrent move');
});

const key = () => randomUUID();

function errorOf(result: PromiseSettledResult<unknown>): DomainError | null {
  if (result.status === 'fulfilled') return null;
  return result.reason instanceof DomainFailure ? result.reason.error : { kind: 'not_found', resource: 'workspace' };
}

async function folderIn(parentFolderId: string | null, name: string) {
  return (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, parentFolderId, name }, key())).response.id;
}

async function listIn(folderId: string | null, name: string) {
  return (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId, name }, key())).response.id;
}

const atEnd = (spaceId: string, folderId: string | null) => ({ spaceId, folderId, beforeListId: null, afterListId: null });
const underFolder = (spaceId: string, parentFolderId: string | null) => ({ spaceId, parentFolderId, beforeFolderId: null, afterFolderId: null });

async function waitForWaiters(event: 'advisory' | 'transactionid' | 'tuple', count: number, description: string) {
  await waitFor(async () => (await waitingSessions(testDb.pool, event)) >= count, { timeoutMs: 10_000, description });
}

describe('[core:structure-move-concurrency] moves under concurrency', () => {
  it('[core:structure-move-concurrency] the move and the creation in the same place wait in line for the structure lock, in arrival order', async () => {
    const folder = await folderIn(null, 'Destination');
    const moved = await listIn(null, 'Moved one');
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${fx.workspaceId}`}::text, 0))`));
    const moving = core.moveList(fx.ctx, moved, atEnd(fx.spaceId, folder), key());
    await waitForWaiters('advisory', 1, 'the move waiting for the structure lock');
    const creating = core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder, name: 'Created' }, key());
    await waitForWaiters('advisory', 2, 'the creation waiting behind the move');
    await held.release();

    await moving;
    const created = (await creating).response.id;
    const order = await testDb.pool.query<{ id: string }>('SELECT id FROM lists WHERE folder_id = $1 ORDER BY position, id', [folder]);
    expect(order.rows.map((row) => row.id)).toEqual([moved, created]);
  });

  it('[core:structure-move-concurrency] a cycle by race: A into B and B into A at the same time, one passes and the other is folder_cycle', async () => {
    const a = await folderIn(null, 'A');
    const b = await folderIn(null, 'B');
    const results = await Promise.allSettled([core.moveFolder(fx.ctx, a, underFolder(fx.spaceId, b), key()), core.moveFolder(fx.ctx, b, underFolder(fx.spaceId, a), key())]);
    const errors = results.map(errorOf);
    expect(errors.filter((error) => error === null)).toHaveLength(1);
    expect(errors.find((error) => error !== null)).toEqual({ kind: 'validation', issues: [{ path: ['parentFolderId'], code: 'folder_cycle' }] });
    const paths = await testDb.pool.query<{ path_ids: string[] }>('SELECT path_ids::text[] AS path_ids FROM folders WHERE id = ANY($1)', [[a, b]]);
    expect(paths.rows.map((row) => row.path_ids.length).sort()).toEqual([1, 2]);
  });

  it('[core:structure-move-concurrency] (a) the policy changed and committed before the move: the old confirmation is refused', async () => {
    const target = (await core.createSpace(fx.ctx, { name: 'Destination' }, key())).response.id;
    const list = await listIn(null, 'List');
    await core.setSpaceAiPolicy(fx.ctx, target, { aiPolicy: 'local_only' }, key());
    await expect(core.moveList(fx.ctx, list, atEnd(target, null), key())).rejects.toMatchObject({
      error: { kind: 'validation', issues: [{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }] },
    });
  });

  it('[core:structure-move-concurrency] (b) the move holds the policies FOR SHARE: the policy change waits for its commit, and the move writes with the policy it confirmed', async () => {
    const target = (await core.createSpace(fx.ctx, { name: 'Destination local' }, key())).response.id;
    await core.setSpaceAiPolicy(fx.ctx, target, { aiPolicy: 'local_only' }, key());
    const list = await listIn(null, 'List');
    const held = await holdLock(testDb.db, (tx) => tx.execute(sql`select id from lists where id = ${list} for update`));
    const moving = core.moveList(fx.ctx, list, { ...atEnd(target, null), aiPolicyChange: { from: 'allowed', to: 'local_only' } }, key());
    await waitForWaiters('transactionid', 1, 'the move waiting for the list row');
    const changing = core.setSpaceAiPolicy(fx.ctx, target, { aiPolicy: 'allowed' }, key());
    await waitForWaiters('transactionid', 2, 'the policy change waiting for the move');
    await held.release();

    expect((await moving).response.spaceId).toBe(target);
    expect((await changing).response.aiPolicy).toBe('allowed');
    const activity = await testDb.pool.query<{ operation: string }>(
      `SELECT operation FROM activity WHERE workspace_id = $1 AND operation IN ('move_list', 'set_space_ai_policy') ORDER BY created_at, id`,
      [fx.workspaceId],
    );
    expect(activity.rows.map((row) => row.operation)).toEqual(['set_space_ai_policy', 'move_list', 'set_space_ai_policy']);
  });

  it('[core:structure-move-concurrency] the move against a subfolder created inside the subtree that goes up: one passes, the other is folder_too_deep', async () => {
    const parent = await folderIn(null, 'Parent');
    const a = await folderIn(null, 'A');
    const a1 = await folderIn(a, 'A1');
    const a2 = await folderIn(a1, 'A2');
    const results = await Promise.allSettled([
      core.moveFolder(fx.ctx, a, underFolder(fx.spaceId, parent), key()),
      core.createFolder(fx.ctx, { spaceId: fx.spaceId, parentFolderId: a2, name: 'A3' }, key()),
    ]);
    const errors = results.map(errorOf);
    expect(errors.filter((error) => error === null)).toHaveLength(1);
    expect(errors.find((error) => error !== null)).toEqual({ kind: 'validation', issues: [{ path: ['parentFolderId'], code: 'folder_too_deep' }] });
    const deepest = await testDb.pool.query<{ deepest: number }>('SELECT max(cardinality(path_ids))::int AS deepest FROM folders WHERE workspace_id = $1', [fx.workspaceId]);
    expect(deepest.rows[0]?.deepest).toBeLessThanOrEqual(FOLDER_MAX_DEPTH);
  });

  it('[core:structure-move-concurrency] concurrent moves among the same siblings end in a strict order', async () => {
    const folder = await folderIn(null, 'Sisters');
    const lists: string[] = [];
    for (let index = 0; index < 8; index += 1) lists.push(await listIn(folder, `List ${String(index)}`));
    const [first, second] = lists;
    const results = await Promise.allSettled(
      lists.slice(2).map((list, index) =>
        core.moveList(fx.ctx, list, { spaceId: fx.spaceId, folderId: folder, beforeListId: index % 2 === 0 ? String(first) : null, afterListId: index % 2 === 0 ? null : String(second) }, key()),
      ),
    );
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const positions = await testDb.pool.query<{ position: string }>('SELECT position FROM lists WHERE folder_id = $1', [folder]);
    expect(new Set(positions.rows.map((row) => row.position)).size).toBe(8);
  });
});
