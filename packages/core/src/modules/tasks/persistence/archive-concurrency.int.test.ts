import { ArchiveTasksResponse, ListId, WorkspaceId, type ArchiveTasksInput, type TaskOutput } from '@physalis/contracts';
import { statuses, workspaces } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createTaskViaCore,
  holdLock,
  openTestDb,
  taskState,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let destination: { id: string; notStarted: string };

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the concurrency of archiving');
  const created = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Destination', position: 'a1' });
  destination = { id: created.list.id, notStarted: created.notStarted.id };
});

function create(title: string, extra: { parentTaskId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

const archiveInput = (task: TaskOutput): ArchiveTasksInput => ({ tasks: [{ taskId: task.id, expectedRevision: task.revision }] });
const archive = (task: TaskOutput) => core.archiveTasks(fx.ctx, archiveInput(task), randomUUID());

async function outcomeOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    if (error instanceof PersistenceError) return { sqlstate: error.code };
    throw error;
  }
}

const archivedIds = (outcome: unknown) => z.object({ response: ArchiveTasksResponse }).parse(outcome).response.archived.map((item) => item.id);
const isSuccess = (outcome: unknown) => typeof outcome === 'object' && outcome !== null && 'response' in outcome;
const REVISION = { kind: 'conflict', reason: 'revision' };
const NOT_FOUND = { kind: 'not_found', resource: 'task' };

async function waitForWaits(event: 'advisory' | 'transactionid' | 'tuple', total: number, description: string): Promise<void> {
  await waitFor(async () => (await waitingSessions(testDb.pool, event)) === total, { timeoutMs: 10_000, description });
}

async function waitForRowWaits(total: number, description: string): Promise<void> {
  await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) === total, { timeoutMs: 10_000, description });
}

const holdPositions = (listId: string) => holdLock(testDb.db, (tx) => lockListPositions(tx, WorkspaceId.parse(fx.workspaceId), ListId.parse(listId)));
const holdStructure = () => holdLock(testDb.db, (tx) => lockWorkspaceStructure(tx, WorkspaceId.parse(fx.workspaceId)));
const holdStatus = (statusId: string) => holdLock(testDb.db, (tx) => tx.select({ id: statuses.id }).from(statuses).where(eq(statuses.id, statusId)).for('update'));
const holdWorkspace = () => holdLock(testDb.db, (tx) => tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, fx.workspaceId)).for('update'));

async function inOrder(held: () => Promise<{ release: () => Promise<void> }>, first: () => Promise<unknown>, second: () => Promise<unknown>) {
  const lock = await held();
  const a = outcomeOf(first());
  await waitForWaits('advisory', 1, 'the first write to wait for the lock');
  const b = outcomeOf(second());
  await waitForWaits('advisory', 2, 'the second write to wait behind the first');
  await lock.release();
  return [await a, await b] as const;
}

async function orphans(): Promise<number> {
  const result = await testDb.pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM tasks t
     JOIN items child ON child.workspace_id = t.workspace_id AND child.id = t.item_id
     JOIN items mother ON mother.workspace_id = t.workspace_id AND mother.id = t.parent_task_id
     WHERE t.workspace_id = $1 AND child.archived_at IS NULL AND child.deleted_at IS NULL AND mother.archived_at IS NOT NULL`,
    [fx.workspaceId],
  );
  return result.rows[0]?.total ?? -1;
}

describe('[core:archive-concurrent-update] archiving against update_task', () => {
  it('[core:archive-concurrent-update] update_task locks the row first: it writes, and the archive sees the new revision and gives conflict revision, without archiving', async () => {
    const task = await create('Updated first');
    const held = await holdStatus(fx.statusIds.closed);
    const update = outcomeOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { statusId: fx.statusIds.closed } }, randomUUID()));
    await waitForWaits('transactionid', 1, 'the update_task stops with the task locked');
    const archiving = outcomeOf(archive(task));
    await waitForRowWaits(2, 'the archive waits for the task row');
    await held.release();

    expect(isSuccess(await update)).toBe(true);
    expect(await archiving).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, task.id)).toMatchObject({ statusId: fx.statusIds.closed, revision: 2, archivedAt: null });
  });

  it('[core:archive-concurrent-update] the archive locks the row first: it archives and update_task gives task_archived, without writing to the archived one', async () => {
    const task = await create('Archived one first');
    const held = await holdWorkspace();
    const archiving = outcomeOf(archive(task));
    await waitForWaits('transactionid', 1, 'the archive stops with the task locked');
    const update = outcomeOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'Edited' } }, randomUUID()));
    await waitForRowWaits(2, 'the update_task waits for the task row');
    await held.release();

    expect(isSuccess(await archiving)).toBe(true);
    expect(await update).toMatchObject({ kind: 'validation', issues: [{ code: 'task_archived' }] });
    const state = await taskState(testDb.db, fx.workspaceId, task.id);
    expect(state).toMatchObject({ title: 'Archived one first', revision: 2 });
    expect(state.archivedAt).not.toBeNull();
  });
});

describe('[core:archive-concurrent-structure] archiving against the structural writes of the same task', () => {
  it('[core:archive-concurrent-structure] creating a subtask: archiving first refuses the creation (parent_archived); creating first brings the new subtask along; an active subtask under an archived parent never stays', async () => {
    const mother = await create('Parent');
    const createChild = (parent: TaskOutput, title: string) => () =>
      core.createTask(fx.ctx, { listId: fx.listId, title, parentTaskId: parent.id }, randomUUID(), new Date());

    const [archived, refused] = await inOrder(holdStructure, () => archive(mother), createChild(mother, 'Child late'));

    expect(isSuccess(archived)).toBe(true);
    expect(refused).toMatchObject({ kind: 'validation', issues: [{ code: 'parent_archived' }] });
    expect(await orphans()).toBe(0);

    const second = await create('Second parent');
    const [createdFirst, archivedAfter] = await inOrder(holdStructure, createChild(second, 'Child early'), () => archive(second));

    expect(isSuccess(createdFirst)).toBe(true);
    expect(archivedIds(archivedAfter)).toHaveLength(2);
    expect(await orphans()).toBe(0);
  });

  it('[core:archive-concurrent-structure] reorder_task: archiving first leaves the reorder with no effect; reordering first makes the archive give conflict revision', async () => {
    const first = await create('Archive before');
    const reorder = (task: TaskOutput) => () =>
      core.reorderTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, beforeTaskId: null, afterTaskId: null, statusId: fx.statusIds.active }, randomUUID());

    const [archived, refused] = await inOrder(() => holdPositions(fx.listId), () => archive(first), reorder(first));

    expect(isSuccess(archived)).toBe(true);
    expect(isSuccess(refused)).toBe(false);
    expect(await taskState(testDb.db, fx.workspaceId, first.id)).toMatchObject({ statusId: fx.statusIds.notStarted, revision: 2 });

    const second = await create('Reorder before');
    const [reordered, stale] = await inOrder(() => holdPositions(fx.listId), reorder(second), () => archive(second));

    expect(isSuccess(reordered)).toBe(true);
    expect(stale).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, second.id)).toMatchObject({ statusId: fx.statusIds.active, revision: 2, archivedAt: null });
    expect(await orphans()).toBe(0);
  });

  it('[core:archive-concurrent-structure] move: archiving first makes the move give not_found; moving first makes the archive give conflict revision', async () => {
    const first = await create('Archive before');
    const moving = (task: TaskOutput) => () => core.moveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: task.revision }], toListId: destination.id }, randomUUID());

    const [archived, refused] = await inOrder(holdStructure, () => archive(first), moving(first));

    expect(isSuccess(archived)).toBe(true);
    expect(refused).toEqual(NOT_FOUND);
    expect(await taskState(testDb.db, fx.workspaceId, first.id)).toMatchObject({ listId: fx.listId, revision: 2 });

    const second = await create('Move before');
    const [moved, stale] = await inOrder(holdStructure, moving(second), () => archive(second));

    expect(isSuccess(moved)).toBe(true);
    expect(stale).toEqual(REVISION);
    expect(await taskState(testDb.db, fx.workspaceId, second.id)).toMatchObject({ listId: destination.id, revision: 2, archivedAt: null });
    expect(await orphans()).toBe(0);
  });

  it('[core:archive-concurrent-structure] reparenting: archiving the parent first refuses making a subtask of it (parent_archived); reparenting first brings the new subtask along', async () => {
    const mother = await create('Parent');
    const early = await create('Wants to be a child early');
    const late = await create('Wants to be a child late');
    const adopt = (child: TaskOutput) => () =>
      core.setTaskParent(fx.ctx, { taskId: child.id, expectedRevision: child.revision, parentTaskId: mother.id }, randomUUID());

    const [archived, refused] = await inOrder(holdStructure, () => archive(mother), adopt(late));

    expect(isSuccess(archived)).toBe(true);
    expect(refused).toMatchObject({ kind: 'validation', issues: [{ code: 'parent_archived' }] });
    expect(await taskState(testDb.db, fx.workspaceId, late.id)).toMatchObject({ parentTaskId: null, archivedAt: null, revision: 1 });
    expect(await orphans()).toBe(0);

    const second = await create('Second parent');
    const adoptSecond = (child: TaskOutput) => () =>
      core.setTaskParent(fx.ctx, { taskId: child.id, expectedRevision: child.revision, parentTaskId: second.id }, randomUUID());
    const [adopted, archivedAfter] = await inOrder(holdStructure, adoptSecond(early), () => archive(second));

    expect(isSuccess(adopted)).toBe(true);
    expect(archivedIds(archivedAfter).sort()).toEqual([second.id, early.id].sort());
    expect(await taskState(testDb.db, fx.workspaceId, early.id)).toMatchObject({ parentTaskId: second.id, revision: 3 });
    expect(await orphans()).toBe(0);
  });
});
