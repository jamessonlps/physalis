import { WorkspaceId } from '@physalis/contracts';
import {
  createCoreFixture,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  structureActivity,
  structureSnapshot,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type StructureSnapshot,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Core } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 40 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Structure workspace');
});

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

async function holdStructureLock(workspaceId: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = testDb.db.transaction(async (tx) => {
    await lockWorkspaceStructure(tx, WorkspaceId.parse(workspaceId));
    markLocked();
    await released;
  });
  await locked;
  return {
    release: async () => {
      release();
      await holder;
    },
  };
}

interface Operation {
  readonly name: 'create_space' | 'create_folder' | 'create_list';
  readonly run: (name: string, key: string, context?: Record<string, string>) => Promise<{ response: { id: string }; replayed: boolean }>;
  readonly effect: StructureSnapshot;
}

function operations(): Operation[] {
  return [
    {
      name: 'create_space',
      run: (name, key, context = {}) => core.createSpace({ ...fx.ctx, ...context }, { name }, key),
      effect: { spaces: 1, folders: 0, lists: 0, statuses: 0, activity: 1, idempotencyKeys: 1 },
    },
    {
      name: 'create_folder',
      run: (name, key, context = {}) => core.createFolder({ ...fx.ctx, ...context }, { spaceId: fx.spaceId, name }, key),
      effect: { spaces: 0, folders: 1, lists: 0, statuses: 0, activity: 1, idempotencyKeys: 1 },
    },
    {
      name: 'create_list',
      run: (name, key, context = {}) => core.createList({ ...fx.ctx, ...context }, { spaceId: fx.spaceId, name }, key),
      effect: { spaces: 0, folders: 0, lists: 1, statuses: 3, activity: 1, idempotencyKeys: 1 },
    },
  ];
}

function plus(base: StructureSnapshot, effect: StructureSnapshot): StructureSnapshot {
  return {
    spaces: base.spaces + effect.spaces,
    folders: base.folders + effect.folders,
    lists: base.lists + effect.lists,
    statuses: base.statuses + effect.statuses,
    activity: base.activity + effect.activity,
    idempotencyKeys: base.idempotencyKeys + effect.idempotencyKeys,
  };
}

describe('[core:idempotent-structure] repetition, divergent request and simultaneous calls', () => {
  for (const operation of operations()) {
    it(`[core:idempotent-structure] ${operation.name}: repeating the key returns the same response marked as a replay, without a new effect, even in another trace`, async () => {
      const first = await operation.run('Original', 'repeats');
      const after = await structureSnapshot(testDb.db, fx.workspaceId);

      const again = await operation.run('  Original ', 'repeats', { traceId: 'b'.repeat(32), sessionId: 'another-session' });

      expect(first.replayed).toBe(false);
      expect(again).toEqual({ response: first.response, replayed: true });
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(after);
      const stored = (await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === operation.name);
      expect(stored).toEqual([{ actorId: fx.actorId, operation: operation.name, key: 'repeats', response: first.response }]);
    });

    it(`[core:idempotent-structure] ${operation.name}: the same key with another name is an idempotency conflict, without effect and with the stored response intact`, async () => {
      const first = await operation.run('Original', 'diverge');
      const after = await structureSnapshot(testDb.db, fx.workspaceId);

      const error = await rejectionOf(operation.run('Another name', 'diverge'));

      expect(error).toBeInstanceOf(DomainFailure);
      expect(error).toMatchObject({ error: { kind: 'conflict', reason: 'idempotency' } });
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(after);
      const stored = (await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === operation.name);
      expect(stored.map((entry) => entry.response)).toEqual([first.response]);
    });

    it(`[core:idempotent-structure] ${operation.name}: 10 simultaneous calls with the same key have a single effect and the same response`, async () => {
      const before = await structureSnapshot(testDb.db, fx.workspaceId);

      const results = await Promise.all(Array.from({ length: 10 }, () => operation.run('Simultaneous request', 'simultaneous')));

      const [first] = results;
      for (const result of results) expect(result.response).toEqual(first?.response);
      expect(results.filter((result) => !result.replayed)).toHaveLength(1);
      expect(results.filter((result) => result.replayed)).toHaveLength(9);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(plus(before, operation.effect));
      expect((await structureActivity(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === operation.name)).toHaveLength(1);
    });
  }

  it('[core:idempotent-structure] with the first transaction still open, the other 9 wait for the key in the database and then return its response', async () => {
    const before = await structureSnapshot(testDb.db, fx.workspaceId);
    const lock = await holdStructureLock(fx.workspaceId);

    const settled = Promise.allSettled(Array.from({ length: 10 }, () => core.createSpace(fx.ctx, { name: 'Waiting' }, 'key-waiting')));
    await waitFor(
      async () => (await waitingSessions(testDb.pool, 'advisory')) === 1 && (await waitingSessions(testDb.pool, 'transactionid')) === 9,
      { timeoutMs: 10_000, description: '1 call on the structural lock and 9 on the reserved key' },
    );
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    await lock.release();

    const results = await settled;
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    const values = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(values.filter((value) => !value.replayed)).toHaveLength(1);
    for (const value of values) expect(value.response).toEqual(values[0]?.response);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(plus(before, operations()[0]?.effect ?? before));
  });

  it('[core:idempotent-structure] the key belongs to the operation: the same key in create_space, create_folder and create_list makes three requests', async () => {
    const space = await core.createSpace(fx.ctx, { name: 'Same name' }, 'key-common');
    const folder = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Same name' }, 'key-common');
    const list = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'Same name' }, 'key-common');

    expect([space.replayed, folder.replayed, list.replayed]).toEqual([false, false, false]);
    expect(new Set([space.response.id, folder.response.id, list.response.id]).size).toBe(3);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).map((entry) => entry.operation).sort()).toEqual([
      'create_folder',
      'create_list',
      'create_space',
    ]);
  });

  it('[core:idempotent-structure] the key belongs to the actor: another actor with the same key makes another request', async () => {
    const byPerson = await core.createSpace(fx.ctx, { name: 'From the person' }, 'key-of-the-actor');
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const byAgent = await core.createSpace(agent.ctx, { name: 'Of the agent' }, 'key-of-the-actor');

    expect(byAgent.replayed).toBe(false);
    expect(byAgent.response.id).not.toBe(byPerson.response.id);
  });

  it('[core:idempotent-structure] the parent goes into the hash: the same key for the list directly in the space and for the list in a folder is conflict', async () => {
    const folder = await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, 'parent-folder');
    const direct = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'List' }, 'parent-list');
    const sameWithNull = await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: null, name: 'List' }, 'parent-list');

    const error = await rejectionOf(core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.response.id, name: 'List' }, 'parent-list'));

    expect(sameWithNull).toEqual({ response: direct.response, replayed: true });
    expect(error).toMatchObject({ error: { kind: 'conflict', reason: 'idempotency' } });
  });

  it('[core:idempotent-structure] a stored response outside the contract becomes PersistenceError, without the parse message', async () => {
    await core.createSpace(fx.ctx, { name: 'Corrupted' }, 'corrupted');
    await testDb.pool.query(`UPDATE idempotency_keys SET response = '{"id":"x"}'::jsonb WHERE key = 'corrupted'`);

    const error = await rejectionOf(core.createSpace(fx.ctx, { name: 'Corrupted' }, 'corrupted'));

    expect(error).toMatchObject({ name: 'PersistenceError', message: 'persistence failure' });
  });
});

describe('[core:serialized-structure] parallel creations at the same level', () => {
  const levels = [
    {
      level: 'spaces in the workspace',
      create: (name: string, key: string) => core.createSpace(fx.ctx, { name }, key),
      siblings: (ids: string[]) => ({ sql: 'SELECT id, position FROM spaces WHERE workspace_id = $1 AND id = ANY($2)', params: [fx.workspaceId, ids] }),
    },
    {
      level: 'folders in the space',
      create: (name: string, key: string) => core.createFolder(fx.ctx, { spaceId: fx.spaceId, name }, key),
      siblings: (ids: string[]) => ({ sql: 'SELECT id, position FROM folders WHERE workspace_id = $1 AND id = ANY($2)', params: [fx.workspaceId, ids] }),
    },
    {
      level: 'lists directly in the space',
      create: (name: string, key: string) => core.createList(fx.ctx, { spaceId: fx.spaceId, name }, key),
      siblings: (ids: string[]) => ({ sql: 'SELECT id, position FROM lists WHERE workspace_id = $1 AND id = ANY($2)', params: [fx.workspaceId, ids] }),
    },
  ] as const;

  for (const level of levels) {
    it(`[core:serialized-structure] 15 parallel creations (${level.level}): all written, distinct positions, no deadlock`, async () => {
      const results = await Promise.allSettled(Array.from({ length: 15 }, (_, index) => level.create(`Item ${String(index)}`, `par-${String(index)}`)));

      expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
      const ids = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value.response.id] : []));
      const query = level.siblings(ids);
      const rows = await testDb.pool.query<{ id: string; position: string }>(query.sql, query.params);
      expect(rows.rows).toHaveLength(15);
      expect(new Set(rows.rows.map((row) => row.position)).size).toBe(15);
    });

    it(`[core:serialized-structure] with the structural lock busy, the creation (${level.level}) waits, and the positions follow the order of arrival`, async () => {
      const baseline = await structureSnapshot(testDb.db, fx.workspaceId);
      const lock = await holdStructureLock(fx.workspaceId);
      const arrivals: Promise<{ response: { id: string } }>[] = [];
      for (let index = 0; index < 5; index += 1) {
        arrivals.push(level.create(`Arrival ${String(index)}`, `arrival-${String(index)}`));
        await waitFor(async () => (await waitingSessions(testDb.pool, 'advisory')) === index + 1, {
          timeoutMs: 10_000,
          description: `${String(index + 1)} creation(s) waiting for the structural lock`,
        });
      }
      const before = await structureSnapshot(testDb.db, fx.workspaceId);
      await lock.release();

      const created = await Promise.all(arrivals);

      expect(before).toEqual(baseline);
      const ids = created.map((result) => result.response.id);
      const query = level.siblings(ids);
      const rows = await testDb.pool.query<{ id: string; position: string }>(query.sql, query.params);
      const byPosition = [...rows.rows].sort((a, b) => Buffer.compare(Buffer.from(a.position), Buffer.from(b.position))).map((row) => row.id);
      expect(byPosition).toEqual(ids);
    });
  }

  it('[core:serialized-structure] parallel creations of space, folder and list in the same workspace all finish, without deadlock', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 30 }, (_, index) => {
        const key = `mixed-${String(index)}`;
        if (index % 3 === 0) return core.createSpace(fx.ctx, { name: `E${String(index)}` }, key);
        if (index % 3 === 1) return core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: `P${String(index)}` }, key);
        return core.createList(fx.ctx, { spaceId: fx.spaceId, name: `L${String(index)}` }, key);
      }),
    );

    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    expect(await structureSnapshot(testDb.db, fx.workspaceId)).toMatchObject({ spaces: 11, folders: 10, lists: 11, statuses: 33 });
  });
});
