import {
  archiveTask,
  createCoreFixture,
  createFolder,
  createTaskViaCore,
  deleteTask,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { getHierarchy } from '../../hierarchy/index.ts';
import { listSubtasks } from './list-subtasks.ts';
import { listTasks } from './list-tasks.ts';
import { getMyWork } from './my-work.ts';
import { listTaskActivity } from './task-activity.ts';

let testDb: TestDb;
let a: CoreFixture;
let b: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  a = await createCoreFixture(testDb.db, 'Workspace A');
  b = await createCoreFixture(testDb.db, 'Workspace B');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

type Extra = Parameters<typeof createTaskViaCore>[1];

function createIn(fx: CoreFixture, title: string, extra: Partial<Extra> = {}) {
  return createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title, ...extra });
}

const TODAY = '2026-11-10';

describe('[core:reads-no-archived] archived and deleted ones stay out of every read and count', () => {
  async function seed() {
    const parent = await createIn(a, 'Visible parent', { dueDate: '2026-11-01' });
    const visibleChild = await createIn(a, 'Visible child', { parentTaskId: parent.id, dueDate: '2026-11-02' });
    const archivedChild = await createIn(a, 'Archived child', { parentTaskId: parent.id, dueDate: '2026-11-02' });
    const deletedChild = await createIn(a, 'Child deleted', { parentTaskId: parent.id, dueDate: '2026-11-02' });
    const archived = await createIn(a, 'Archived one', { dueDate: TODAY });
    const deleted = await createIn(a, 'Deleted one', { dueDate: TODAY });
    const archivedClosed = await createIn(a, 'Archived one and closed', { statusId: a.statusIds.closed });
    await archiveTask(testDb.db, archivedChild.id);
    await deleteTask(testDb.db, deletedChild.id);
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);
    await archiveTask(testDb.db, archivedClosed.id);
    return { parent, visibleChild, archived, deleted };
  }

  it('[core:reads-no-archived] the list brings neither archived nor deleted ones, not even in the total, with or without the closed group', async () => {
    const { parent } = await seed();

    const open = await listTasks(testDb.db, a.ctx, { listId: a.listId });
    const withClosed = await listTasks(testDb.db, a.ctx, { listId: a.listId, filters: { showClosed: true } });
    const searched = await listTasks(testDb.db, a.ctx, { listId: a.listId, filters: { q: 'archived' } });

    expect(open.items.map((item) => item.id)).toEqual([parent.id]);
    expect([open.total, withClosed.total, searched.total]).toEqual([1, 1, 0]);
    expect(withClosed.items.map((item) => item.title)).toEqual(['Visible parent']);
    expect(searched.items).toEqual([]);
  });

  it('[core:reads-no-archived] the subtask count and the listed subtasks ignore the archived and the deleted ones', async () => {
    const { parent, visibleChild } = await seed();

    const page = await listTasks(testDb.db, a.ctx, { listId: a.listId });
    const subtasks = await listSubtasks(testDb.db, a.ctx, parent.id);

    expect(page.items[0]?.subtasks).toEqual({ total: 1, closed: 0 });
    expect(subtasks.items.map((item) => item.id)).toEqual([visibleChild.id]);
  });

  it('[core:reads-no-archived] the hierarchy does not count archived or deleted ones in openCount', async () => {
    await seed();

    const { spaces } = await getHierarchy(testDb.db, a.ctx);

    expect(spaces[0]?.lists[0]?.openCount).toBe(1);
  });

  it('[core:reads-no-archived] "My work" does not bring archived or deleted ones, not even in the total', async () => {
    const { parent, visibleChild } = await seed();

    const work = await getMyWork(testDb.db, a.ctx, TODAY, '2026-11-08');

    expect(work.overdue.items.map((item) => item.id)).toEqual([parent.id, visibleChild.id]);
    expect(work.overdue.total).toBe(2);
    expect(work.week).toEqual({ items: [], total: 0 });
    expect(work.done).toEqual({ items: [], total: 0 });
  });

  it('[core:reads-no-archived] subtasks and the activity of an archived or deleted task are not_found', async () => {
    const { archived, deleted } = await seed();

    for (const task of [archived, deleted]) {
      expect(await domainErrorOf(listSubtasks(testDb.db, a.ctx, task.id)), task.title).toEqual({ kind: 'not_found', resource: 'task' });
      expect(await domainErrorOf(listTaskActivity(testDb.db, a.ctx, task.id, {})), task.title).toEqual({
        kind: 'not_found',
        resource: 'task',
      });
    }
  });
});

describe('[core:cross-workspace-reads] nothing crosses workspaces', () => {
  it('[core:cross-workspace-reads] the list, subtasks and activity of another workspace are not_found, the same as what does not exist', async () => {
    const task = await createIn(b, 'Do B');

    expect(await domainErrorOf(listTasks(testDb.db, a.ctx, { listId: b.listId }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(listSubtasks(testDb.db, a.ctx, task.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(listTaskActivity(testDb.db, a.ctx, task.id, {}))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:cross-workspace-reads] the hierarchy, the list and "My work" of each workspace only have what belongs to it', async () => {
    await createFolder(testDb.db, { workspaceId: b.workspaceId, spaceId: b.spaceId });
    await createIn(a, 'Do A', { dueDate: '2026-11-01' });
    await createIn(b, 'Do B', { dueDate: '2026-11-01' });
    await createIn(b, 'B today', { dueDate: TODAY });

    const hierarchyA = await getHierarchy(testDb.db, a.ctx);
    const pageA = await listTasks(testDb.db, a.ctx, { listId: a.listId });
    const workA = await getMyWork(testDb.db, a.ctx, TODAY, '2026-11-08');
    const workB = await getMyWork(testDb.db, b.ctx, TODAY, '2026-11-08');

    expect(hierarchyA.spaces.map((space) => space.id)).toEqual([a.spaceId]);
    expect(hierarchyA.spaces[0]?.folders).toEqual([]);
    expect(hierarchyA.spaces[0]?.lists[0]?.openCount).toBe(1);
    expect(pageA.items.map((item) => item.title)).toEqual(['Do A']);
    expect(workA.overdue.items.map((item) => item.title)).toEqual(['Do A']);
    expect(workA.week.total).toBe(0);
    expect(workB.overdue.items.map((item) => item.title)).toEqual(['Do B']);
    expect(workB.week.items.map((item) => item.title)).toEqual(['B today']);
  });

  it('[core:cross-workspace-reads] the same ref in both workspaces mixes neither the list nor the activity', async () => {
    const inA = await createIn(a, 'Do A');
    const inB = await createIn(b, 'Do B');

    expect(inA.ref).toBe(inB.ref);
    expect((await listTasks(testDb.db, b.ctx, { listId: b.listId })).items.map((item) => item.id)).toEqual([inB.id]);
    expect((await listTaskActivity(testDb.db, b.ctx, inB.id, {})).items).toHaveLength(1);
  });

  it('[core:cross-workspace-reads] an actor from another workspace in the context is forbidden in every read', async () => {
    const task = await createIn(a, 'Do A');
    const outsider = { workspaceId: a.workspaceId, actorId: b.actorId };

    const failures = await Promise.all([
      domainErrorOf(getHierarchy(testDb.db, outsider)),
      domainErrorOf(listTasks(testDb.db, outsider, { listId: a.listId })),
      domainErrorOf(listSubtasks(testDb.db, outsider, task.id)),
      domainErrorOf(listTaskActivity(testDb.db, outsider, task.id, {})),
      domainErrorOf(getMyWork(testDb.db, outsider, TODAY, '2026-11-08')),
    ]);

    expect(failures).toEqual(Array.from({ length: 5 }, () => ({ kind: 'forbidden' })));
  });

  it('[core:cross-workspace-reads] a context outside the format is a validation error on context, before any query', async () => {
    const bad = { workspaceId: 'x', actorId: a.actorId };

    for (const read of [
      () => getHierarchy(testDb.db, bad),
      () => listTasks(testDb.db, bad, { listId: a.listId }),
      () => listSubtasks(testDb.db, bad, a.listId),
      () => listTaskActivity(testDb.db, bad, a.listId, {}),
      () => getMyWork(testDb.db, bad, TODAY, '2026-11-08'),
    ]) {
      expect(await domainErrorOf(read())).toMatchObject({ kind: 'validation', issues: [{ path: ['context', 'workspaceId'] }] });
    }
  });
});
