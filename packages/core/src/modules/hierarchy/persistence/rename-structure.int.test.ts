import { ListId, WorkspaceId, type DomainError, type DomainResource } from '@physalis/contracts';
import { activity } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createSpace,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  structureSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let folderId: string;
let listInFolderId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for renaming');
  const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Original Folder' });
  folderId = folder.id;
  const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId, name: 'Folder list' });
  listInFolderId = list.id;
});

async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

interface Kind {
  readonly operation: 'rename_space' | 'rename_folder' | 'rename_list';
  readonly table: 'spaces' | 'folders' | 'lists';
  readonly id: () => string;
  readonly resource: DomainResource;
  readonly rename: (
    ctx: { workspaceId: string; actorId: string; traceId?: string },
    id: string,
    name: string,
    key: string,
  ) => Promise<{ readonly response: object; readonly replayed: boolean }>;
  readonly node: (name: string) => Record<string, unknown>;
}

const KINDS: readonly Kind[] = [
  {
    operation: 'rename_space',
    table: 'spaces',
    resource: 'space',
    id: () => fx.spaceId,
    rename: (ctx, id, name, key) => core.renameSpace(ctx, id, { name }, key),
    node: (name) => ({ id: fx.spaceId, name }),
  },
  {
    operation: 'rename_folder',
    table: 'folders',
    resource: 'folder',
    id: () => folderId,
    rename: (ctx, id, name, key) => core.renameFolder(ctx, id, { name }, key),
    node: (name) => ({ id: folderId, spaceId: fx.spaceId, name }),
  },
  {
    operation: 'rename_list',
    table: 'lists',
    resource: 'list',
    id: () => listInFolderId,
    rename: (ctx, id, name, key) => core.renameList(ctx, id, { name }, key),
    node: (name) => ({ id: listInFolderId, spaceId: fx.spaceId, folderId, name }),
  },
];

const Named = z.object({ name: z.string() });

function nameIn(value: unknown): string {
  return Named.parse(value).name;
}

async function nameOf(table: Kind['table'], id: string): Promise<string> {
  const result = await testDb.pool.query<{ name: string }>(`SELECT name FROM ${table} WHERE id = $1`, [id]);
  const row = result.rows[0];
  if (row === undefined) throw new Error('row not found');
  return row.name;
}

async function renameActivity(workspaceId: string = fx.workspaceId) {
  return testDb.db
    .select({
      actorId: activity.actorId,
      operation: activity.operation,
      itemId: activity.itemId,
      before: activity.before,
      after: activity.after,
      revision: activity.revision,
      traceId: activity.traceId,
      sessionId: activity.sessionId,
    })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.operation, ['rename_space', 'rename_folder', 'rename_list'])))
    .orderBy(asc(activity.createdAt), asc(activity.id));
}

describe('[core:rename-structure] renaming space, folder and list', () => {
  for (const kind of KINDS) {
    it(`[core:rename-structure] ${kind.operation}: writes the normalized name, returns the renamed node and the activity keeps the name before and after, with the trace_id and without item or revision`, async () => {
      const before = await nameOf(kind.table, kind.id());
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);
      const traceId = 'a'.repeat(32);

      const result = await kind.rename({ ...fx.ctx, traceId }, kind.id(), `  new action  `, 'rename-1');

      expect(result.replayed).toBe(false);
      expect(result.response).toEqual(kind.node('new action'));
      expect(await nameOf(kind.table, kind.id())).toBe('new action');
      expect(await renameActivity()).toEqual([
        {
          actorId: fx.actorId,
          operation: kind.operation,
          itemId: null,
          before: { id: kind.id(), name: before },
          after: { id: kind.id(), name: 'new action' },
          revision: null,
          traceId,
          sessionId: null,
        },
      ]);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual({ ...snapshot, activity: snapshot.activity + 1, idempotencyKeys: snapshot.idempotencyKeys + 1 });
    });
  }

  it('[core:rename-structure] the new name appears in the hierarchy, and the positions, the children and the other rows stay as they were', async () => {
    const positions = async () => {
      const result = await testDb.pool.query<{ id: string; position: string; space_id: string }>(
        'SELECT id, position, space_id FROM folders UNION ALL SELECT id, position, space_id FROM lists ORDER BY id',
      );
      return result.rows;
    };
    const positionsBefore = await positions();
    const other = await createSpace(testDb.db, { workspaceId: fx.workspaceId, name: 'Another space', position: 'a5' });

    await core.renameSpace(fx.ctx, fx.spaceId, { name: 'Brand new space' }, 'k1');
    await core.renameFolder(fx.ctx, folderId, { name: 'new Folder' }, 'k2');
    await core.renameList(fx.ctx, listInFolderId, { name: 'New list' }, 'k3');

    const { spaces } = await core.getHierarchy(fx.ctx);
    const space = spaces.find((candidate) => candidate.id === fx.spaceId);
    expect(space?.name).toBe('Brand new space');
    expect(space?.folders.map((folder) => [folder.name, folder.lists.map((list) => list.name)])).toEqual([['new Folder', ['New list']]]);
    expect(spaces.find((candidate) => candidate.id === other.id)?.name).toBe('Another space');
    expect(await positions()).toEqual(positionsBefore);
  });

  it('[core:rename-structure] the list directly in the space comes back with folderId null', async () => {
    const result = await core.renameList(fx.ctx, fx.listId, { name: 'Direct' }, 'direct');

    expect(result.response).toEqual({ id: fx.listId, spaceId: fx.spaceId, folderId: null, name: 'Direct' });
  });

  for (const kind of KINDS) {
    it(`[core:rename-structure] ${kind.operation}: repeating the key returns the stored response marked as a replay, without a new activity, even after the node was renamed by another key`, async () => {
      const first = await kind.rename(fx.ctx, kind.id(), 'First name', 'repeats');
      await kind.rename(fx.ctx, kind.id(), 'Second name', 'other-key');
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);

      const again = await kind.rename({ ...fx.ctx, traceId: 'b'.repeat(32) }, kind.id(), '  First name ', 'repeats');

      expect(again).toEqual({ response: first.response, replayed: true });
      expect(await nameOf(kind.table, kind.id())).toBe('Second name');
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
      expect((await renameActivity()).map((entry) => nameIn(entry.after))).toEqual(['First name', 'Second name']);
      const stored = (await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.operation === kind.operation && entry.key === 'repeats');
      expect(stored).toEqual([{ actorId: fx.actorId, operation: kind.operation, key: 'repeats', response: first.response }]);
    });

    it(`[core:rename-structure] ${kind.operation}: the same key with another name is an idempotency conflict, without effect`, async () => {
      await kind.rename(fx.ctx, kind.id(), 'Original', 'diverge');
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);

      const error = await domainErrorOf(kind.rename(fx.ctx, kind.id(), 'Another name', 'diverge'));

      expect(error).toEqual({ kind: 'conflict', reason: 'idempotency' });
      expect(await nameOf(kind.table, kind.id())).toBe('Original');
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    });

    it(`[core:rename-structure] ${kind.operation}: a name equal to the current one (also after trimming and NFC) writes no activity, only the response stored with the key`, async () => {
      await kind.rename(fx.ctx, kind.id(), 'Café', 'first');
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);

      const same = await kind.rename(fx.ctx, kind.id(), ' Café ', 'same');

      expect(same).toEqual({ response: kind.node('Café'), replayed: false });
      expect(await nameOf(kind.table, kind.id())).toBe('Café');
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual({ ...snapshot, idempotencyKeys: snapshot.idempotencyKeys + 1 });
      expect(await renameActivity()).toHaveLength(1);
      const again = await kind.rename(fx.ctx, kind.id(), 'Café', 'same');
      expect(again).toEqual({ response: same.response, replayed: true });
    });

    it(`[core:rename-structure] ${kind.operation}: the agent is refused (forbidden) with a token and an active session, without effect and without reserving the key`, async () => {
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
      const before = await nameOf(kind.table, kind.id());
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);

      const error = await domainErrorOf(kind.rename(grant.ctx, kind.id(), 'Of the agent', 'agent'));

      expect(error).toEqual({ kind: 'forbidden' });
      expect(await nameOf(kind.table, kind.id())).toBe(before);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    });

    it(`[core:rename-structure] ${kind.operation}: a node that does not exist, an invalid name and an id that is not a UUID write nothing`, async () => {
      const snapshot = await structureSnapshot(testDb.db, fx.workspaceId);

      expect(await domainErrorOf(kind.rename(fx.ctx, '019a0000-0000-7000-8000-00000000dead', 'x', 'nothing'))).toEqual({ kind: 'not_found', resource: kind.resource });
      expect(await domainErrorOf(kind.rename(fx.ctx, kind.id(), '   ', 'blank'))).toMatchObject({ kind: 'validation', issues: [{ path: ['name'], code: 'too_small' }] });
      expect(await domainErrorOf(kind.rename(fx.ctx, 'nothing', 'x', 'bad-id'))).toMatchObject({ kind: 'validation' });

      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    });

    it(`[core:rename-structure] ${kind.operation}: separate workspaces: the node of another workspace is not_found and stays intact, and the outside actor is forbidden`, async () => {
      const other = await createCoreFixture(testDb.db, 'Another workspace');
      const mine = await structureSnapshot(testDb.db, fx.workspaceId);
      const theirs = await structureSnapshot(testDb.db, other.workspaceId);

      expect(await domainErrorOf(kind.rename(other.ctx, kind.id(), 'Intrusion', 'from-outside'))).toEqual({ kind: 'not_found', resource: kind.resource });
      expect(await domainErrorOf(kind.rename({ workspaceId: fx.workspaceId, actorId: other.actorId }, kind.id(), 'Intruder', 'intruder'))).toEqual({ kind: 'forbidden' });

      expect(await nameOf(kind.table, kind.id())).not.toMatch(/Intrusion|Intruder/);
      expect(await structureSnapshot(testDb.db, fx.workspaceId)).toEqual(mine);
      expect(await structureSnapshot(testDb.db, other.workspaceId)).toEqual(theirs);
      expect(await renameActivity(other.workspaceId)).toEqual([]);
    });
  }

  it('[core:rename-structure] separate workspaces: the same request and the same key in two workspaces rename each one its own', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace');

    await core.renameSpace(fx.ctx, fx.spaceId, { name: 'From here' }, 'same-key');
    await core.renameSpace(other.ctx, other.spaceId, { name: 'From there' }, 'same-key');

    expect([await nameOf('spaces', fx.spaceId), await nameOf('spaces', other.spaceId)]).toEqual(['From here', 'From there']);
  });

  it('[core:rename-structure] the last write wins, without revision: renames in a row by the person and by another key all stay in the activity', async () => {
    await core.renameList(fx.ctx, listInFolderId, { name: 'One' }, 'one');
    await core.renameList(fx.ctx, listInFolderId, { name: 'Two' }, 'two');
    await core.renameList(fx.ctx, listInFolderId, { name: 'One' }, 'three');

    expect(await nameOf('lists', listInFolderId)).toBe('One');
    expect((await renameActivity()).map((entry) => [nameIn(entry.before), nameIn(entry.after)])).toEqual([
      ['Folder list', 'One'],
      ['One', 'Two'],
      ['Two', 'One'],
    ]);
  });

  it('[core:rename-structure] simultaneous requests with different names end with one of them and one activity each, in a chain, none lost', async () => {
    const names = Array.from({ length: 6 }, (_, index) => `Simultaneous ${String(index)}`);

    await Promise.all(names.map((name, index) => core.renameFolder(fx.ctx, folderId, { name }, `sim-${String(index)}`)));

    const final = await nameOf('folders', folderId);
    expect(names).toContain(final);
    const entries = await renameActivity();
    expect(entries).toHaveLength(6);
    const next = new Map(entries.map((entry) => [nameIn(entry.before), nameIn(entry.after)]));
    expect(next.size).toBe(6);
    const path = ['Original Folder'];
    for (let step = 0; step < 6; step += 1) path.push(next.get(path[step] ?? '') ?? '');
    expect(path.slice(1).sort()).toEqual([...names].sort());
    expect(path.at(-1)).toBe(final);
  });

  it('[core:rename-structure] renaming does not wait for the workspace structural lock nor the positions one: with both held by another transaction, it finishes', async () => {
    const structure = await holdLock(testDb.db, async (tx) => lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId)));
    const positions = await holdLock(testDb.db, async (tx) => lockListPositions(tx, WorkspaceId.parse(fx.workspaceId), ListId.parse(listInFolderId)));
    try {
      let timer: NodeJS.Timeout | undefined;
      const gaveUp = new Promise<'waited'>((resolve) => {
        timer = setTimeout(() => {
          resolve('waited');
        }, 5_000);
      });
      const done = await Promise.race([core.renameList(fx.ctx, listInFolderId, { name: 'Without waiting' }, 'without-waiting').then(() => 'finished' as const), gaveUp]);
      clearTimeout(timer);

      expect(done).toBe('finished');
    } finally {
      await positions.release();
      await structure.release();
    }
    expect(await nameOf('lists', listInFolderId)).toBe('Without waiting');
  });
});
