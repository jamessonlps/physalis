import type { TaskOutput } from '@physalis/contracts';
import { activity } from '@physalis/db';
import { activityOf, createCoreFixture, createTaskViaCore, idempotencyEntries, openTestDb, taskState, workspaceSnapshot, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace from Trash');
});

const key = () => `trash-${randomUUID()}`;

function create(title: string, extra: { parentTaskId?: string; statusId?: string; listId?: string; dueDate?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, {
    ...fx.ctx,
    listId: extra.listId ?? fx.listId,
    title,
    ...(extra.parentTaskId === undefined ? {} : { parentTaskId: extra.parentTaskId }),
    ...(extra.statusId === undefined ? {} : { statusId: extra.statusId }),
    ...(extra.dueDate === undefined ? {} : { dueDate: extra.dueDate }),
  });
}

async function trash(task: TaskOutput) {
  return core.deleteTask(fx.ctx, task.id, { expectedRevision: (await rowOf(task.id)).revision }, key());
}

interface Row {
  revision: number;
  deletedAt: Date | null;
  deletedStamp: string | null;
  deletedBy: string | null;
  archivedAt: Date | null;
  statusId: string;
  listId: string;
}

async function rowOf(id: string): Promise<Row> {
  const result = await testDb.pool.query<Row>(
    `SELECT i.revision, i.deleted_at AS "deletedAt", to_char(i.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "deletedStamp",
            i.deleted_by_actor_id AS "deletedBy", i.archived_at AS "archivedAt", t.status_id AS "statusId", t.list_id AS "listId"
     FROM items i JOIN tasks t ON t.item_id = i.id WHERE i.id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('item missing');
  return row;
}

async function exists(id: string): Promise<boolean> {
  return ((await testDb.pool.query('SELECT 1 FROM items WHERE id = $1', [id])).rowCount ?? 0) > 0;
}

async function ageTrash(days: number, ...ids: string[]): Promise<void> {
  await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = ANY($2::uuid[])`, [String(days), ids]);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

const refuses = (code: string) => ({ kind: 'validation', issues: [{ path: ['taskId'], code }] });

describe('[core:trash-delete-with-subtasks] deleting the task with its subtasks', () => {
  it('[core:trash-delete-with-subtasks] the parent goes with the subtasks not yet deleted, with the same instant and the actor, revision + 1 and one activity per task; the one deleted earlier is not touched', async () => {
    const mother = await create('Parent');
    const first = await create('Child A', { parentTaskId: mother.id });
    const second = await create('Child B', { parentTaskId: mother.id });
    const earlier = await create('Child from before', { parentTaskId: mother.id });
    const outsider = await create('Other');
    await trash(earlier);
    const earlierRow = await rowOf(earlier.id);
    const earlierActivity = await activityOf(testDb.db, fx.workspaceId, earlier.id);

    const result = await core.deleteTask(fx.ctx, mother.id, { expectedRevision: 1 }, 'delete-tree');

    expect(result.replayed).toBe(false);
    const family = [mother, first, second].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(result.response.deleted).toEqual(family.map((task) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision: 2 })));
    const rows = await Promise.all(family.map((task) => rowOf(task.id)));
    expect(new Set(rows.map((row) => row.deletedStamp)).size).toBe(1);
    expect(rows.every((row) => row.deletedAt !== null && row.deletedBy === fx.actorId && row.revision === 2)).toBe(true);
    expect(result.response.deletedAt).toBe(rows[0]?.deletedAt?.toISOString());
    expect(await rowOf(earlier.id)).toEqual(earlierRow);
    expect(await activityOf(testDb.db, fx.workspaceId, earlier.id)).toEqual(earlierActivity);
    for (const task of family) {
      const entries = (await activityOf(testDb.db, fx.workspaceId, task.id)).filter((entry) => entry.operation === 'delete_task');
      expect(entries).toEqual([
        { actorId: fx.actorId, operation: 'delete_task', before: { deletedAt: null }, after: { deletedAt: result.response.deletedAt }, revision: 2, traceId: null },
      ]);
    }
    expect(result.response.deleted.map((task) => task.id)).not.toContain(earlier.id);
    expect(result.response.deleted.map((task) => task.id)).not.toContain(outsider.id);
    const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
    expect(page.items.map((item) => item.title)).toEqual(['Other']);
  });

  it('[core:trash-delete-with-subtasks] a repeat returns the stored response without writing again; another request with the same key is a conflict', async () => {
    const task = await create('Repeated');
    const first = await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, 'delete-repeated');
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const again = await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, 'delete-repeated');

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    const other = await create('Another task');
    expect(await errorOf(core.deleteTask(fx.ctx, other.id, { expectedRevision: 1 }, 'delete-repeated'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });

  it('[core:trash-delete-with-subtasks] a different revision is a conflict and writes nothing; the task that does not exist, the one from another workspace and the already deleted one are not_found', async () => {
    const task = await create('With review');
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'Changed' } }, key());
    const snapshot = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const keys = await idempotencyEntries(testDb.db, fx.workspaceId);

    expect(await errorOf(core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, key()))).toEqual({ kind: 'conflict', reason: 'revision' });

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(snapshot);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keys);
    expect((await rowOf(task.id)).deletedAt).toBeNull();
    const missing = await errorOf(core.deleteTask(fx.ctx, randomUUID(), { expectedRevision: 1 }, key()));
    expect(missing).toEqual({ kind: 'not_found', resource: 'task' });
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await errorOf(core.deleteTask(stranger.ctx, task.id, { expectedRevision: 2 }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    await trash(task);
    expect(await errorOf(core.deleteTask(fx.ctx, task.id, { expectedRevision: 3 }, key()))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:trash-delete-with-subtasks] an agent is forbidden, before reserving the key, and an archived task can also be deleted (and comes back archived)', async () => {
    const task = await create('Of the agent');
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);

    expect(await errorOf(core.deleteTask({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, task.id, { expectedRevision: 1 }, key()))).toEqual({ kind: 'forbidden' });

    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect((await rowOf(task.id)).deletedAt).toBeNull();
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }] }, key());
    const archivedAt = (await rowOf(task.id)).archivedAt;
    await core.deleteTask(fx.ctx, task.id, { expectedRevision: 2 }, key());
    await core.restoreFromTrash(fx.ctx, task.id, key());
    const back = await rowOf(task.id);
    expect(back.archivedAt).toEqual(archivedAt);
    expect(back.revision).toBe(4);
  });
});

describe('[core:trash-restore] restoring from the trash', () => {
  it('[core:trash-restore] the task comes back with the subtasks of the same instant, without the ones deleted earlier, and the revision, the activity and the reads follow', async () => {
    const mother = await create('Parent');
    const together = await create('Child together', { parentTaskId: mother.id });
    const earlier = await create('Child from before', { parentTaskId: mother.id });
    await trash(earlier);
    await core.deleteTask(fx.ctx, mother.id, { expectedRevision: 1 }, key());
    const stampBefore = (await rowOf(mother.id)).deletedAt?.toISOString();

    const result = await core.restoreFromTrash(fx.ctx, mother.id, 'restore-tree');

    expect(result.replayed).toBe(false);
    const family = [mother, together].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(result.response.restored).toEqual(family.map((task) => ({ id: task.id, ref: task.ref, parentTaskId: task.parentTaskId, revision: 3 })));
    for (const task of family) {
      const row = await rowOf(task.id);
      expect(row).toMatchObject({ deletedAt: null, deletedBy: null, revision: 3 });
      const entries = (await activityOf(testDb.db, fx.workspaceId, task.id)).filter((entry) => entry.operation === 'restore_from_trash');
      expect(entries).toEqual([{ actorId: fx.actorId, operation: 'restore_from_trash', before: { deletedAt: stampBefore }, after: { deletedAt: null }, revision: 3, traceId: null }]);
    }
    expect((await rowOf(earlier.id)).deletedAt).not.toBeNull();
    const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
    expect(page.items.map((item) => item.title)).toEqual(['Parent']);
    expect((await core.getTask(fx.ctx, together.id)).title).toBe('Child together');
    expect(await errorOf(core.getTask(fx.ctx, earlier.id))).toEqual({ kind: 'not_found', resource: 'task' });
    const trashPage = await core.listTrash(fx.ctx, {});
    expect(trashPage.items.map((item) => (item.kind === 'task' ? item.task.title : item.doc.title))).toEqual(['Child from before']);
    expect(await core.restoreFromTrash(fx.ctx, mother.id, 'restore-tree')).toEqual({ response: result.response, replayed: true });
  });

  it('[core:trash-restore] outside the trash it gives not_in_trash, the expired one too; the subtask only comes back with the parent; the one that does not exist and the one from another workspace are not_found; an agent is forbidden', async () => {
    const live = await create('Active one');
    expect(await errorOf(core.restoreFromTrash(fx.ctx, live.id, key()))).toEqual(refuses('not_in_trash'));
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    await trash(mother);
    expect(await errorOf(core.restoreFromTrash(fx.ctx, child.id, key()))).toEqual(refuses('parent_in_trash'));
    expect((await rowOf(child.id)).deletedAt).not.toBeNull();
    await ageTrash(31, mother.id, child.id);
    expect(await errorOf(core.restoreFromTrash(fx.ctx, mother.id, key()))).toEqual(refuses('not_in_trash'));
    expect(await errorOf(core.restoreFromTrash(fx.ctx, randomUUID(), key()))).toEqual({ kind: 'not_found', resource: 'task' });
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await errorOf(core.restoreFromTrash(stranger.ctx, mother.id, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await errorOf(core.restoreFromTrash({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, mother.id, key()))).toEqual({ kind: 'forbidden' });
  });

  it('[core:trash-restore] a subtask deleted alone comes back alone, with the parent alive', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    await trash(child);

    const result = await core.restoreFromTrash(fx.ctx, child.id, key());

    expect(result.response.restored.map((task) => task.id)).toEqual([child.id]);
    expect((await rowOf(mother.id)).revision).toBe(1);
    expect((await core.getTask(fx.ctx, child.id)).parentTaskId).toBe(mother.id);
  });
});

describe('[core:trash-restore-deleted-list] the source list no longer exists', () => {
  it('[core:trash-restore-deleted-list] list, folder or space archived gives 422 list_gone, writes nothing, and works again when the list comes back', async () => {
    const task = await create('In the list that goes away');
    await trash(task);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [fx.listId]);
    expect(await errorOf(core.restoreFromTrash(fx.ctx, task.id, key()))).toEqual(refuses('list_gone'));
    expect((await core.listTrash(fx.ctx, {})).items[0]?.origin.available).toBe(false);
    await testDb.pool.query('UPDATE lists SET archived_at = NULL WHERE id = $1', [fx.listId]);
    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [fx.spaceId]);
    expect(await errorOf(core.restoreFromTrash(fx.ctx, task.id, key()))).toEqual(refuses('list_gone'));
    await testDb.pool.query('UPDATE spaces SET archived_at = NULL WHERE id = $1', [fx.spaceId]);

    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual({ ...before, idempotencyKeys: before.idempotencyKeys });
    expect((await rowOf(task.id)).deletedAt).not.toBeNull();
    expect((await core.restoreFromTrash(fx.ctx, task.id, key())).response.restored).toHaveLength(1);
  });

  it('[core:trash-restore-deleted-list] an archived folder also prevents the return', async () => {
    const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Folder' }, key())).response;
    const list = (await core.createList(fx.ctx, { spaceId: fx.spaceId, folderId: folder.id, name: 'List in folder' }, key())).response;
    const task = await create('In the folder', { listId: list.id });
    await trash(task);
    await testDb.pool.query('UPDATE folders SET archived_at = now() WHERE id = $1', [folder.id]);

    expect(await errorOf(core.restoreFromTrash(fx.ctx, task.id, key()))).toEqual(refuses('list_gone'));
    const origin = (await core.listTrash(fx.ctx, {})).items[0]?.origin;
    expect(origin).toMatchObject({ listId: list.id, listName: 'List in folder', folderName: 'Folder', available: false });
    expect(origin?.spaceName).not.toBe('');
  });
});

describe('[core:trash-restore-deleted-status] the status of the deleted task was deleted', () => {
  it('[core:trash-restore-deleted-status] deleting the status (only the trashed task uses it, with no destination) takes the task to the default of its group, and it comes back in that one', async () => {
    const hierarchy = await core.getHierarchy(fx.ctx);
    const statuses = hierarchy.spaces.flatMap((space) => space.lists).find((list) => list.id === fx.listId)?.statuses ?? [];
    const extra = (await core.createStatus(fx.ctx, fx.listId, { name: 'In review', color: 'blue', group: 'active' }, key())).response;
    const defaultActive = statuses.find((status) => status.group === 'active')?.id;
    const task = await create('In review', { statusId: extra.id });
    await trash(task);

    await core.deleteStatus(fx.ctx, fx.listId, extra.id, {}, key());
    const result = await core.restoreFromTrash(fx.ctx, task.id, key());

    expect(result.response.restored).toHaveLength(1);
    expect((await rowOf(task.id)).statusId).toBe(defaultActive);
    expect((await core.getTask(fx.ctx, task.id)).statusId).toBe(defaultActive);
  });
});

describe('the "Trash" list', () => {
  it('[core:trash-delete-with-subtasks] shows who deleted, when, the origin and the days left; the subtask that went with the parent goes under it; the expired one and those of another person do not show up; paginates by keyset', async () => {
    const mother = await create('Parent');
    await create('Child together', { parentTaskId: mother.id });
    const alone = await create('Lonely');
    const old = await create('Old');
    await trash(old);
    await ageTrash(10, old.id);
    await core.deleteTask(fx.ctx, mother.id, { expectedRevision: 1 }, key());
    await trash(alone);
    const expired = await create('Expired');
    await trash(expired);
    await ageTrash(31, expired.id);

    const first = await core.listTrash(fx.ctx, { limit: 2 });

    expect(first.total).toBe(3);
    expect(first.items.map((item) => (item.kind === 'task' ? item.task.title : item.doc.title))).toEqual(['Lonely', 'Parent']);
    expect(first.items[1]).toMatchObject({ subtaskCount: 1, deletedByActorId: fx.actorId, daysLeft: 30, origin: { listId: fx.listId, available: true, folderName: null } });
    expect(first.items[1]?.purgeAt).toBe(new Date(new Date(first.items[1]?.deletedAt ?? '').getTime() + 30 * 86_400_000).toISOString());
    expect(first.nextCursor).not.toBeNull();
    const second = await core.listTrash(fx.ctx, { limit: 2, cursor: first.nextCursor });
    expect(second.items.map((item) => (item.kind === 'task' ? item.task.title : item.doc.title))).toEqual(['Old']);
    expect(second.items[0]?.daysLeft).toBe(20);
    expect(second.nextCursor).toBeNull();
    expect(await errorOf(core.listTrash(fx.ctx, { cursor: 'not-a-cursor' }))).toMatchObject({ kind: 'validation' });
    const stranger = await createCoreFixture(testDb.db, 'No Trash');
    expect((await core.listTrash(stranger.ctx, {})).total).toBe(0);
    expect(await errorOf(core.listTrash({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('the permanent deletion requested by the person', () => {
  it('[core:trash-purge] only applies to the task that is already in the trash, and takes its subtasks, leaving the activity with only the ref', async () => {
    const mother = await create('Parent with secret title');
    const child = await create('Child', { parentTaskId: mother.id });
    const live = await create('Active one');
    expect(await errorOf(core.purgeTrashedTask(fx.ctx, live.id, key()))).toEqual(refuses('not_in_trash'));
    await trash(mother);

    const result = await core.purgeTrashedTask(fx.ctx, mother.id, 'purge-one');

    expect(result.response.purged).toEqual([mother, child].sort((a, b) => (a.id < b.id ? -1 : 1)).map((task) => ({ id: task.id, ref: task.ref })));
    expect(await exists(mother.id)).toBe(false);
    expect(await exists(child.id)).toBe(false);
    expect(await exists(live.id)).toBe(true);
    const purges = await testDb.db.select({ operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after, actorId: activity.actorId }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'purge_task')));
    expect(purges).toHaveLength(2);
    expect(purges.every((row) => row.itemId === null && row.after === null && row.actorId === fx.actorId)).toBe(true);
    expect(purges.map((row) => row.before).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([{ ref: mother.ref }, { ref: child.ref }].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    expect(await core.purgeTrashedTask(fx.ctx, mother.id, 'purge-one')).toEqual({ response: result.response, replayed: true });
    expect(await errorOf(core.purgeTrashedTask(fx.ctx, mother.id, key()))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await errorOf(core.purgeTrashedTask({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, live.id, key()))).toEqual({ kind: 'forbidden' });
  });

  it('[core:trash-purge] the expired task can still be permanently deleted, and the parent with a live subtask is refused', async () => {
    const task = await create('Expired');
    await trash(task);
    await ageTrash(40, task.id);
    expect((await core.purgeTrashedTask(fx.ctx, task.id, key())).response.purged).toHaveLength(1);

    const mother = await create('Parent');
    const child = await create('Live child', { parentTaskId: mother.id });
    await testDb.pool.query('UPDATE items SET deleted_at = now(), deleted_by_actor_id = $2 WHERE id = $1', [mother.id, fx.actorId]);
    expect(await errorOf(core.purgeTrashedTask(fx.ctx, mother.id, key()))).toEqual(refuses('not_in_trash'));
    expect(await exists(child.id)).toBe(true);
    expect(await taskState(testDb.db, fx.workspaceId, mother.id)).toBeDefined();
  });
});
