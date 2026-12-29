import { conflict, notFound, validation, type Comment, type ExecutionContextInput, type TaskOutput } from '@physalis/contracts';
import { activity, comments, favorites, idempotencyKeys } from '@physalis/db';
import { archiveTask, createCoreFixture, createTaskViaCore, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { requestHash } from '../../../shared/domain/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let acquired = 0;

const key = () => randomUUID();

beforeAll(async () => {
  testDb = await openTestDb();
  testDb.pool.on('acquire', () => {
    acquired += 1;
  });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Writes by ref workspace');
});

function newTask(title: string): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
}

async function checkouts<T>(call: () => Promise<T>): Promise<{ result: T; checkouts: number }> {
  const before = acquired;
  const result = await call();
  return { result, checkouts: acquired - before };
}

async function storedHash(ctx: ExecutionContextInput, operation: string, idempotencyKey: string): Promise<string | undefined> {
  const [row] = await testDb.db
    .select({ requestHash: idempotencyKeys.requestHash })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.workspaceId, ctx.workspaceId), eq(idempotencyKeys.actorId, ctx.actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, idempotencyKey)));
  return row?.requestHash;
}

async function commentActivities(taskId: string) {
  const rows = await testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, taskId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.filter((row) => row.operation.endsWith('_comment'));
}

function shape(comment: Comment) {
  return { taskId: comment.taskId, author: comment.author, session: comment.session, bodyMd: comment.bodyMd, edited: comment.editedAt !== null };
}

describe('[core:task-idorref-writes] the comment and favorite writes by the id or by the ref', () => {
  it('[core:task-idorref-writes] add, edit and delete a comment by ref write the same rows, activities and responses as by id, in one transaction each', async () => {
    const byId = await newTask('By id');
    const byRef = await newTask('By ref');
    await core.addComment(fx.ctx, byId.id, { bodyMd: 'Warm-up' }, key());
    await core.deleteComment(fx.ctx, byId.id, (await core.listComments(fx.ctx, byId.id, {})).items[0]?.id ?? '', key());

    const addedById = await core.addComment(fx.ctx, byId.id, { bodyMd: 'Text' }, key());
    const added = await checkouts(() => core.addComment(fx.ctx, byRef.ref.toLowerCase(), { bodyMd: 'Text' }, key()));
    expect(added.checkouts).toBe(1);
    expect(added.result.replayed).toBe(false);
    expect(added.result.response.taskId).toBe(byRef.id);
    expect(shape(added.result.response)).toEqual({ ...shape(addedById.response), taskId: byRef.id });

    const editedById = await core.editComment(fx.ctx, byId.id, addedById.response.id, { bodyMd: 'Text edited' }, key());
    const edited = await checkouts(() => core.editComment(fx.ctx, byRef.ref, added.result.response.id, { bodyMd: 'Text edited' }, key()));
    expect(edited.checkouts).toBe(1);
    expect(shape(edited.result.response)).toEqual({ ...shape(editedById.response), taskId: byRef.id });

    const deletedById = await core.deleteComment(fx.ctx, byId.id, addedById.response.id, key());
    const deletedByRef = await checkouts(() => core.deleteComment(fx.ctx, byRef.ref, added.result.response.id, key()));
    expect(deletedByRef.checkouts).toBe(1);
    expect(deletedByRef.result.response).toEqual({ id: added.result.response.id });
    expect(deletedById.response).toEqual({ id: addedById.response.id });

    const rows = await testDb.db.select({ itemId: comments.itemId, bodyMd: comments.bodyMd, deletedAt: comments.deletedAt }).from(comments).where(eq(comments.id, added.result.response.id));
    expect(rows.map((row) => ({ itemId: row.itemId, bodyMd: row.bodyMd, deleted: row.deletedAt !== null }))).toEqual([{ itemId: byRef.id, bodyMd: 'Text edited', deleted: true }]);
    const commentId = added.result.response.id;
    expect(await commentActivities(byRef.id)).toEqual([
      { operation: 'add_comment', itemId: byRef.id, before: null, after: { commentId }, revision: null },
      { operation: 'edit_comment', itemId: byRef.id, before: { commentId }, after: { commentId }, revision: null },
      { operation: 'delete_comment', itemId: byRef.id, before: { commentId }, after: null, revision: null },
    ]);
    expect((await commentActivities(byId.id)).slice(-3).map((row) => row.operation)).toEqual(['add_comment', 'edit_comment', 'delete_comment']);
  });

  it('[core:task-idorref-writes] favorite and unfavorite by ref answer with the task id and write the same row as by id, in one transaction each', async () => {
    const task = await newTask('Favorite');
    const byId = await core.setFavorite(fx.ctx, { kind: 'task', id: task.id }, key());
    await core.unsetFavorite(fx.ctx, { kind: 'task', id: task.id }, key());

    const set = await checkouts(() => core.setFavorite(fx.ctx, { kind: 'task', id: task.ref.toLowerCase() }, key()));
    expect(set.checkouts).toBe(1);
    expect(set.result).toEqual(byId);
    expect(set.result.response).toEqual({ kind: 'task', id: task.id, favorite: true });
    const rows = await testDb.db.select({ itemId: favorites.itemId, listId: favorites.listId }).from(favorites).where(and(eq(favorites.workspaceId, fx.workspaceId), eq(favorites.actorId, fx.actorId)));
    expect(rows).toEqual([{ itemId: task.id, listId: null }]);

    const unset = await checkouts(() => core.unsetFavorite(fx.ctx, { kind: 'task', id: task.ref }, key()));
    expect(unset.checkouts).toBe(1);
    expect(unset.result.response).toEqual({ kind: 'task', id: task.id, favorite: false });
    expect(await testDb.db.select({ itemId: favorites.itemId }).from(favorites).where(eq(favorites.workspaceId, fx.workspaceId))).toEqual([]);
  });

  it('[core:task-idorref-writes] a ref that does not exist is not_found without reserving the key', async () => {
    const task = await newTask('Exists');
    const writes: readonly [string, (locator: string, idempotencyKey: string) => Promise<unknown>][] = [
      ['add_comment', (locator, k) => core.addComment(fx.ctx, locator, { bodyMd: 'Oi' }, k)],
      ['set_favorite', (locator, k) => core.setFavorite(fx.ctx, { kind: 'task', id: locator }, k)],
      ['unset_favorite', (locator, k) => core.unsetFavorite(fx.ctx, { kind: 'task', id: locator }, k)],
    ];
    for (const [operation, write] of writes) {
      const reused = key();
      expect(await domainErrorOf(write('TASK-9999', reused)), operation).toEqual(notFound('task'));
      expect(await storedHash(fx.ctx, operation, reused), operation).toBeUndefined();
      expect(await write(task.ref, reused), operation).toMatchObject({ replayed: false });
    }
    const commentId = (await core.listComments(fx.ctx, task.id, {})).items[0]?.id ?? '';
    expect(await domainErrorOf(core.editComment(fx.ctx, 'TASK-9999', commentId, { bodyMd: 'x' }, key()))).toEqual(notFound('task'));
    expect(await domainErrorOf(core.deleteComment(fx.ctx, 'TASK-9999', commentId, key()))).toEqual(notFound('task'));
  });

  it('[core:task-idorref-writes] favoriting an archived task by ref is task_archived on id, unfavoriting it works, and commenting it is task_archived on taskId', async () => {
    const task = await newTask('Archived one');
    await core.setFavorite(fx.ctx, { kind: 'task', id: task.ref }, key());
    await archiveTask(testDb.db, task.id);

    expect(await domainErrorOf(core.setFavorite(fx.ctx, { kind: 'task', id: task.ref }, key()))).toEqual(validation([{ path: ['id'], code: 'task_archived' }]));
    expect((await core.unsetFavorite(fx.ctx, { kind: 'task', id: task.ref }, key())).response).toEqual({ kind: 'task', id: task.id, favorite: false });
    expect(await domainErrorOf(core.addComment(fx.ctx, task.ref, { bodyMd: 'Oi' }, key()))).toEqual(validation([{ path: ['taskId'], code: 'task_archived' }]));
  });
});

describe('[core:task-idorref-hash] the request hash of the five writes', () => {
  it('[core:task-idorref-hash] by id, the stored request_hash is the one of the old format, for each of the five writes, with the id as it came', async () => {
    const task = await newTask('Hash by id');
    for (const id of [task.id, task.id.toUpperCase()]) {
      const keys = { add: key(), edit: key(), del: key(), set: key(), unset: key() };
      const { response } = await core.addComment(fx.ctx, id, { bodyMd: 'Text' }, keys.add);
      await core.editComment(fx.ctx, id, response.id, { bodyMd: 'Text 2' }, keys.edit);
      await core.deleteComment(fx.ctx, id, response.id, keys.del);
      await core.setFavorite(fx.ctx, { kind: 'task', id }, keys.set);
      await core.unsetFavorite(fx.ctx, { kind: 'task', id }, keys.unset);

      expect(await storedHash(fx.ctx, 'add_comment', keys.add)).toBe(requestHash('add_comment', { taskId: id, bodyMd: 'Text' }));
      expect(await storedHash(fx.ctx, 'edit_comment', keys.edit)).toBe(requestHash('edit_comment', { taskId: id, commentId: response.id, bodyMd: 'Text 2' }));
      expect(await storedHash(fx.ctx, 'delete_comment', keys.del)).toBe(requestHash('delete_comment', { taskId: id, commentId: response.id }));
      expect(await storedHash(fx.ctx, 'set_favorite', keys.set)).toBe(requestHash('set_favorite', { kind: 'task', id }));
      expect(await storedHash(fx.ctx, 'unset_favorite', keys.unset)).toBe(requestHash('unset_favorite', { kind: 'task', id }));
    }
  });

  it('[core:task-idorref-hash] the same ref under the same key repeats; the id and the ref of the same task under the same key are conflict idempotency', async () => {
    const task = await newTask('Hash by ref');
    const byRef = key();
    const first = await core.addComment(fx.ctx, 'task-' + task.ref.slice('TASK-'.length), { bodyMd: 'Oi' }, byRef);
    const again = await core.addComment(fx.ctx, task.ref, { bodyMd: 'Oi' }, byRef);
    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await storedHash(fx.ctx, 'add_comment', byRef)).toBe(requestHash('add_comment', { taskId: task.ref, bodyMd: 'Oi' }));
    expect(await domainErrorOf(core.addComment(fx.ctx, task.id, { bodyMd: 'Oi' }, byRef))).toEqual(conflict('idempotency'));

    const favoriteKey = key();
    await core.setFavorite(fx.ctx, { kind: 'task', id: task.id }, favoriteKey);
    expect(await domainErrorOf(core.setFavorite(fx.ctx, { kind: 'task', id: task.ref }, favoriteKey))).toEqual(conflict('idempotency'));
    expect((await core.setFavorite(fx.ctx, { kind: 'task', id: task.id }, favoriteKey)).replayed).toBe(true);
  });

  it('[core:task-idorref-hash] the repeat by id after the task went to the trash gives the stored response; a new key is not_found', async () => {
    const task = await newTask('Goes to the trash');
    const commentKey = key();
    const favoriteKey = key();
    const added = await core.addComment(fx.ctx, task.id, { bodyMd: 'Before from trash' }, commentKey);
    const favorited = await core.setFavorite(fx.ctx, { kind: 'task', id: task.id }, favoriteKey);
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: task.revision }, key());

    expect(await core.addComment(fx.ctx, task.id, { bodyMd: 'Before from trash' }, commentKey)).toEqual({ response: added.response, replayed: true });
    expect(await core.setFavorite(fx.ctx, { kind: 'task', id: task.id }, favoriteKey)).toEqual({ response: favorited.response, replayed: true });
    expect(await domainErrorOf(core.addComment(fx.ctx, task.id, { bodyMd: 'Before from trash' }, key()))).toEqual(notFound('task'));
    expect(await domainErrorOf(core.setFavorite(fx.ctx, { kind: 'task', id: task.ref }, key()))).toEqual(notFound('task'));
  });
});
