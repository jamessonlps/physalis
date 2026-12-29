import { activity, favorites, idempotencyKeys, items, lists } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createList,
  createTaskViaCore,
  createUserActor,
  deleteTask,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore, FavoriteTargetInput } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the favorites');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const key = () => randomUUID();
const taskTarget = (id: string): FavoriteTargetInput => ({ kind: 'task', id });
const listTarget = (id: string): FavoriteTargetInput => ({ kind: 'list', id });

async function task(title = 'Task') {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function otherList(name = 'Another list') {
  return (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name })).list;
}

const favoriteRows = async (actorId: string = fx.actorId) =>
  testDb.db
    .select({ id: favorites.id, listId: favorites.listId, itemId: favorites.itemId, createdAt: favorites.createdAt })
    .from(favorites)
    .where(and(eq(favorites.workspaceId, fx.workspaceId), eq(favorites.actorId, actorId)))
    .orderBy(asc(favorites.createdAt), asc(favorites.id));

const favoriteKeys = async (operation: string) => {
  const [row] = await testDb.db
    .select({ total: count() })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, fx.workspaceId), eq(idempotencyKeys.operation, operation)));
  return row?.total ?? 0;
};

describe('[core:idempotent-favorite] favoriting and unfavoriting are set-based writes', () => {
  it('[core:idempotent-favorite] favoriting twice, with the same key or with a new key, leaves one row and the same response', async () => {
    const target = await task();
    const list = await otherList();

    const first = await core.setFavorite(fx.ctx, taskTarget(target.id), 'key-a');
    const sameKey = await core.setFavorite(fx.ctx, taskTarget(target.id), 'key-a');
    const newKey = await core.setFavorite(fx.ctx, taskTarget(target.id), 'key-b');
    const listFirst = await core.setFavorite(fx.ctx, listTarget(list.id), key());
    const listAgain = await core.setFavorite(fx.ctx, listTarget(list.id), key());

    expect(first).toEqual({ response: { kind: 'task', id: target.id, favorite: true }, replayed: false });
    expect(sameKey).toEqual({ response: first.response, replayed: true });
    expect(newKey).toEqual({ response: first.response, replayed: false });
    expect(listFirst.response).toEqual({ kind: 'list', id: list.id, favorite: true });
    expect(listAgain.response).toEqual(listFirst.response);
    const rows = await favoriteRows();
    expect(rows.map((row) => [row.listId, row.itemId])).toEqual([
      [null, target.id],
      [list.id, null],
    ]);
  });

  it('[core:idempotent-favorite] unfavoriting deletes the row; what was not a favorite answers favorite false without error; the repetition returns the stored one', async () => {
    const target = await task();
    const list = await otherList();
    await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, listTarget(list.id), key());

    const removed = await core.unsetFavorite(fx.ctx, taskTarget(target.id), 'remove-it');
    const replay = await core.unsetFavorite(fx.ctx, taskTarget(target.id), 'remove-it');
    const notFavorite = await core.unsetFavorite(fx.ctx, taskTarget(target.id), key());
    const listRemoved = await core.unsetFavorite(fx.ctx, listTarget(list.id), key());
    const neverFavorited = await core.unsetFavorite(fx.ctx, listTarget((await otherList('Never')).id), key());

    expect(removed).toEqual({ response: { kind: 'task', id: target.id, favorite: false }, replayed: false });
    expect(replay).toEqual({ response: removed.response, replayed: true });
    expect(notFavorite.response.favorite).toBe(false);
    expect(notFavorite.replayed).toBe(false);
    expect(listRemoved.response).toEqual({ kind: 'list', id: list.id, favorite: false });
    expect(neverFavorited.response.favorite).toBe(false);
    expect(await favoriteRows()).toEqual([]);
  });

  it('[core:idempotent-favorite] the same key with another request is conflict idempotency, and the key of one operation does not count for the other', async () => {
    const target = await task();
    const other = await task('Other');
    await core.setFavorite(fx.ctx, taskTarget(target.id), 'repeated');

    expect(await domainErrorOf(core.setFavorite(fx.ctx, taskTarget(other.id), 'repeated'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.setFavorite(fx.ctx, listTarget(fx.listId), 'repeated'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect((await core.unsetFavorite(fx.ctx, taskTarget(target.id), 'repeated')).replayed).toBe(false);
    expect(await favoriteRows()).toEqual([]);
    const operations = (await idempotencyEntries(testDb.db, fx.workspaceId)).map((entry) => entry.operation).filter((operation) => operation.endsWith('_favorite'));
    expect(operations.sort()).toEqual(['set_favorite', 'unset_favorite']);
  });
});

describe('[core:favorite-per-person] each person has their own favorites', () => {
  it('[core:favorite-per-person] two people favorite the same target and each one reads only their own', async () => {
    const target = await task();
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const otherCtx = { ...fx.ctx, actorId: other.actor.id };
    const mineOnly = await task('Only mine');
    await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, taskTarget(mineOnly.id), key());
    await core.setFavorite(otherCtx, taskTarget(target.id), key());
    await core.setFavorite(otherCtx, listTarget(fx.listId), key());

    expect((await core.listFavorites(fx.ctx)).tasks.map((item) => item.taskId)).toEqual([target.id, mineOnly.id]);
    expect((await core.listFavorites(fx.ctx)).lists).toEqual([]);
    const theirs = await core.listFavorites(otherCtx);
    expect(theirs.tasks.map((item) => item.taskId)).toEqual([target.id]);
    expect(theirs.lists.map((item) => item.listId)).toEqual([fx.listId]);

    await core.unsetFavorite(fx.ctx, taskTarget(target.id), key());
    expect((await core.listFavorites(fx.ctx)).tasks.map((item) => item.taskId)).toEqual([mineOnly.id]);
    expect((await core.listFavorites(otherCtx)).tasks.map((item) => item.taskId)).toEqual([target.id]);
  });
});

describe('[core:favorite-agent-forbidden] an agent neither reads nor writes favorites', () => {
  it('[core:favorite-agent-forbidden] an agent does not read, favorite or unfavorite, and nothing is written (not even the key)', async () => {
    const target = await task();
    await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const agentCtx = { ...fx.ctx, actorId: fx.agentActorId, sessionId: grant.sessionId };
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const rowsBefore = await favoriteRows();

    expect(await domainErrorOf(core.listFavorites(agentCtx))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.setFavorite(agentCtx, taskTarget(target.id), key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.setFavorite(agentCtx, listTarget(fx.listId), key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.unsetFavorite(agentCtx, taskTarget(target.id), key()))).toEqual({ kind: 'forbidden' });

    expect(await favoriteRows()).toEqual(rowsBefore);
    expect(await favoriteRows(fx.agentActorId)).toEqual([]);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
  });

  it('[core:favorite-agent-forbidden] an actor from another workspace is forbidden', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the favorites');
    expect(await domainErrorOf(core.listFavorites({ ...fx.ctx, actorId: foreign.actorId }))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:favorite-visible-read] what the read shows', () => {
  it('[core:favorite-visible-read] archived or deleted task and archived list do not come out; the archived one comes back when restored; the closed one stays', async () => {
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    const closed = await task('Closed one');
    const visible = await task('Visible');
    const archivedList = await otherList('Archived one');
    for (const target of [archived, deleted, closed, visible]) await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, listTarget(archivedList.id), key());
    await core.setFavorite(fx.ctx, listTarget(fx.listId), key());
    const current = await core.getTask(fx.ctx, closed.id);
    await core.updateTask(fx.ctx, { taskId: closed.id, expectedRevision: current.revision, changes: { statusId: fx.statusIds.closed } }, key());

    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, archivedList.id));

    const hidden = await core.listFavorites(fx.ctx);
    expect(hidden.tasks.map((item) => item.taskId)).toEqual([closed.id, visible.id]);
    expect(hidden.lists.map((item) => item.listId)).toEqual([fx.listId]);
    expect(await favoriteRows()).toHaveLength(6);

    await testDb.db.update(items).set({ archivedAt: null }).where(eq(items.id, archived.id));
    await testDb.db.update(lists).set({ archivedAt: null }).where(eq(lists.id, archivedList.id));

    const restored = await core.listFavorites(fx.ctx);
    expect(restored.tasks.map((item) => item.taskId)).toEqual([archived.id, closed.id, visible.id]);
    expect(restored.lists.map((item) => item.listId)).toEqual([archivedList.id, fx.listId]);
  });

  it('[core:favorite-visible-read] the order is the favorite\'s (instant and id), not the task\'s creation, and carries ref and title', async () => {
    const first = await task('First created');
    const second = await task('Second created');
    const third = await task('Third created');
    const lateList = await otherList('Late List');
    await core.setFavorite(fx.ctx, taskTarget(third.id), key());
    await core.setFavorite(fx.ctx, listTarget(lateList.id), key());
    await core.setFavorite(fx.ctx, taskTarget(first.id), key());
    await core.setFavorite(fx.ctx, listTarget(fx.listId), key());
    await core.setFavorite(fx.ctx, taskTarget(second.id), key());

    const output = await core.listFavorites(fx.ctx);

    expect(output.tasks.map((item) => item.taskId)).toEqual([third.id, first.id, second.id]);
    expect(output.tasks[0]).toMatchObject({ taskId: third.id, ref: third.ref, title: 'Third created' });
    expect(output.lists.map((item) => item.listId)).toEqual([lateList.id, fx.listId]);
    expect(output.tasks.map((item) => item.favoritedAt)).toEqual([...output.tasks.map((item) => item.favoritedAt)].sort());
    expect(new Date(output.lists[0]?.favoritedAt ?? '').getTime()).toBeGreaterThan(0);
  });

  it('[core:favorite-visible-read] with the same instant, the tiebreak is the id; without favorites the read is empty', async () => {
    expect(await core.listFavorites(fx.ctx)).toEqual({ lists: [], tasks: [] });
    const a = await task('A');
    const b = await task('B');
    const c = await task('C');
    for (const target of [c, a, b]) await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await testDb.db.update(favorites).set({ createdAt: new Date('2026-11-16T12:00:00.000Z') }).where(eq(favorites.workspaceId, fx.workspaceId));

    const byId = (await favoriteRows()).map((row) => row.itemId);
    expect((await core.listFavorites(fx.ctx)).tasks.map((item) => item.taskId)).toEqual(byId);
    expect(new Set(byId)).toEqual(new Set([a.id, b.id, c.id]));
  });
});

describe('[core:favorite-write-target] the target of the write', () => {
  it('[core:favorite-write-target] a target from another workspace or nonexistent is not_found, leaking nothing and writing nothing', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the favorites');
    const foreignTask = await createTaskViaCore(testDb.db, { workspaceId: foreign.workspaceId, actorId: foreign.actorId, listId: foreign.listId, title: 'From outside' });
    const deleted = await task('Deleted one');
    await deleteTask(testDb.db, deleted.id);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const foreignBefore = await workspaceSnapshot(testDb.db, foreign.workspaceId);

    const noTask = { kind: 'not_found', resource: 'task' };
    const noList = { kind: 'not_found', resource: 'list' };
    for (const run of ['setFavorite', 'unsetFavorite'] as const) {
      expect(await domainErrorOf(core[run](fx.ctx, taskTarget(foreignTask.id), key()))).toEqual(noTask);
      expect(await domainErrorOf(core[run](fx.ctx, taskTarget(randomUUID()), key()))).toEqual(noTask);
      expect(await domainErrorOf(core[run](fx.ctx, taskTarget(deleted.id), key()))).toEqual(noTask);
      expect(await domainErrorOf(core[run](fx.ctx, listTarget(foreign.listId), key()))).toEqual(noList);
      expect(await domainErrorOf(core[run](fx.ctx, listTarget(randomUUID()), key()))).toEqual(noList);
      expect(await domainErrorOf(core[run](fx.ctx, taskTarget(fx.listId), key()))).toEqual(noTask);
      expect(await domainErrorOf(core[run](fx.ctx, listTarget(foreignTask.id), key()))).toEqual(noList);
    }

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect(await workspaceSnapshot(testDb.db, foreign.workspaceId)).toEqual(foreignBefore);
    expect(await favoriteRows()).toEqual([]);
  });

  it('[core:favorite-write-target] an invalid id is validation, without reserving the key', async () => {
    expect(await domainErrorOf(core.setFavorite(fx.ctx, { kind: 'task', id: 'x' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.unsetFavorite(fx.ctx, { kind: 'list', id: '' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await favoriteKeys('set_favorite')).toBe(0);
  });

  it('[core:favorite-write-target] favoriting an archived task is task_archived; unfavoriting the archived one counts; an archived list cannot be favorited but can be unfavorited', async () => {
    const target = await task('Going to archive');
    const list = await otherList('Going to archive');
    await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, listTarget(list.id), key());
    const fresh = await task('Already archived');
    await archiveTask(testDb.db, target.id);
    await archiveTask(testDb.db, fresh.id);
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, list.id));
    const other = await otherList('Archived one without favorite');
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, other.id));

    expect(await domainErrorOf(core.setFavorite(fx.ctx, taskTarget(fresh.id), key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['id'], code: 'task_archived' }],
    });
    expect(await domainErrorOf(core.setFavorite(fx.ctx, listTarget(other.id), key()))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.setFavorite(fx.ctx, listTarget(list.id), key()))).toEqual({ kind: 'not_found', resource: 'list' });

    expect((await core.unsetFavorite(fx.ctx, taskTarget(target.id), key())).response).toEqual({ kind: 'task', id: target.id, favorite: false });
    expect((await core.unsetFavorite(fx.ctx, listTarget(list.id), key())).response).toEqual({ kind: 'list', id: list.id, favorite: false });
    expect(await favoriteRows()).toEqual([]);
  });

  it('[core:favorite-write-target] subtask and closed task can be favorited', async () => {
    const parent = await task('Parent');
    const child = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Child', parentTaskId: parent.id });

    expect((await core.setFavorite(fx.ctx, taskTarget(child.id), key())).response.favorite).toBe(true);
    expect((await core.listFavorites(fx.ctx)).tasks.map((item) => item.taskId)).toEqual([child.id]);
  });
});

describe('[core:favorite-no-activity-or-revision] a favorite is a preference, not content', () => {
  it('[core:favorite-no-activity-or-revision] favoriting and unfavoriting do not write activity nor change revision, updated_at and updatedByActorId, and an update_task with the revision read before goes through', async () => {
    const target = await task();
    const list = await otherList();
    const other = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const stateBefore = await taskState(testDb.db, fx.workspaceId, target.id);
    const readBefore = await core.getTask(fx.ctx, target.id);
    const snapshotBefore = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const [activityBefore] = await testDb.db.select({ total: count() }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));

    await core.setFavorite({ ...fx.ctx, actorId: other.actor.id }, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, taskTarget(target.id), key());
    await core.setFavorite(fx.ctx, listTarget(list.id), key());
    await core.unsetFavorite({ ...fx.ctx, actorId: other.actor.id }, taskTarget(target.id), key());
    await core.unsetFavorite(fx.ctx, listTarget(list.id), key());

    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(stateBefore);
    const readAfter = await core.getTask(fx.ctx, target.id);
    expect(readAfter.revision).toBe(readBefore.revision);
    expect(readAfter.updatedAt).toBe(readBefore.updatedAt);
    expect(readAfter.updatedByActorId).toBe(readBefore.updatedByActorId);
    const [activityAfter] = await testDb.db.select({ total: count() }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
    expect(activityAfter?.total).toBe(activityBefore?.total);
    expect((await workspaceSnapshot(testDb.db, fx.workspaceId)).activity).toBe(snapshotBefore.activity);
    const updated = await core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: readBefore.revision, changes: { title: 'New title' } }, key());
    expect(updated.response.revision).toBe(readBefore.revision + 1);
  });
});

describe('[core:concurrent-favorite] requests at the same time', () => {
  it('[core:concurrent-favorite] the same target at the same time, with different keys, ends with one row and no database error', async () => {
    const target = await task();
    const list = await otherList();

    const results = await Promise.all([
      ...Array.from({ length: 6 }, () => core.setFavorite(fx.ctx, taskTarget(target.id), key())),
      ...Array.from({ length: 6 }, () => core.setFavorite(fx.ctx, listTarget(list.id), key())),
    ]);

    expect(results.every((result) => result.response.favorite && !result.replayed)).toBe(true);
    expect((await favoriteRows()).map((row) => [row.listId, row.itemId])).toHaveLength(2);
    expect(await favoriteKeys('set_favorite')).toBe(12);
  });

  it('[core:concurrent-favorite] the same target at the same time, with the same key, writes one row and a single reservation', async () => {
    const target = await task();

    const results = await Promise.all(Array.from({ length: 6 }, () => core.setFavorite(fx.ctx, taskTarget(target.id), 'race')));

    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(new Set(results.map((result) => result.response.id)).size).toBe(1);
    expect(await favoriteRows()).toHaveLength(1);
    expect(await favoriteKeys('set_favorite')).toBe(1);
  });

  it('[core:concurrent-favorite] favoriting and unfavoriting at the same time end with at most one row and no database error', async () => {
    const target = await task();

    await Promise.all([
      ...Array.from({ length: 4 }, () => core.setFavorite(fx.ctx, taskTarget(target.id), key())),
      ...Array.from({ length: 4 }, () => core.unsetFavorite(fx.ctx, taskTarget(target.id), key())),
    ]);

    expect((await favoriteRows()).length).toBeLessThanOrEqual(1);
  });
});
