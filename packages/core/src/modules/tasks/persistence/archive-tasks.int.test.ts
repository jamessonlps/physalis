import { TaskId, type ArchiveTasksInput, type TaskOutput } from '@physalis/contracts';
import { activity, tasks } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createTaskViaCore,
  deleteTask,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_archive_failure (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_fail_archive() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.operation IN ('archive_task', 'restore_task') AND EXISTS (SELECT 1 FROM test_archive_failure WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure caused in the middle of archiving' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_archive_activity BEFORE INSERT ON activity FOR EACH ROW EXECUTE FUNCTION test_fail_archive();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for archiving');
});

function create(title: string, extra: { parentTaskId?: string; statusId?: string; ctx?: CoreFixture['ctx']; listId?: string } = {}): Promise<TaskOutput> {
  return createTaskViaCore(testDb.db, {
    ...(extra.ctx ?? fx.ctx),
    listId: extra.listId ?? fx.listId,
    title,
    ...(extra.parentTaskId === undefined ? {} : { parentTaskId: extra.parentTaskId }),
    ...(extra.statusId === undefined ? {} : { statusId: extra.statusId }),
  });
}

function archiveInput(list: readonly TaskOutput[]): ArchiveTasksInput {
  return { tasks: list.map((task) => ({ taskId: task.id, expectedRevision: task.revision })) };
}

function fresh(task: TaskOutput): Promise<TaskOutput> {
  return core.getTask(fx.ctx, task.id);
}

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error instanceof DomainFailure ? error.error : error;
  }
  throw new Error('should refuse');
}

async function stampOf(taskId: string): Promise<{ stamp: string | null; at: Date | null; revision: number }> {
  const result = await testDb.pool.query<{ stamp: string | null; at: Date | null; revision: number }>(
    `SELECT to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS stamp, archived_at AS at, revision FROM items WHERE id = $1`,
    [taskId],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error('item missing');
  return row;
}

async function everything(workspaceId = fx.workspaceId) {
  const ids = await testDb.db.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.workspaceId, workspaceId)).orderBy(asc(tasks.itemId));
  return {
    tasks: await Promise.all(ids.map(({ id }) => taskState(testDb.db, workspaceId, id))),
    counts: await workspaceSnapshot(testDb.db, workspaceId),
    keys: await idempotencyEntries(testDb.db, workspaceId),
  };
}

async function activeTitles(): Promise<string[]> {
  const page = await core.listTasks(fx.ctx, { listId: fx.listId, filters: { showClosed: true }, limit: 100 });
  return page.items.map((item) => item.title);
}

const sorted = (ids: readonly string[]) => [...ids].sort();

describe('[core:archive-tree] archiving the task with its subtasks', () => {
  it('[core:archive-tree] parent and active subtasks disappear from reads together, with the same archived_at, revision + 1 and one activity per task; the subtask archived earlier is not touched', async () => {
    const mother = await create('Parent');
    const first = await create('Child A', { parentTaskId: mother.id });
    const second = await create('Child B', { parentTaskId: mother.id, statusId: fx.statusIds.closed });
    const earlier = await create('Child from before', { parentTaskId: mother.id });
    const outsider = await create('Another task');
    await core.archiveTasks(fx.ctx, archiveInput([earlier]), 'archive-before');
    const earlierStamp = await stampOf(earlier.id);
    const earlierActivity = await activityOf(testDb.db, fx.workspaceId, earlier.id);

    const result = await core.archiveTasks(fx.ctx, archiveInput([mother]), 'archive-tree');

    expect(result.replayed).toBe(false);
    expect(result.response.archived).toEqual(
      sorted([mother.id, first.id, second.id]).map((id) => {
        const task = [mother, first, second].find((item) => item.id === id) ?? mother;
        return { id, ref: task.ref, parentTaskId: task.parentTaskId, revision: 2 };
      }),
    );
    const stamps = await Promise.all([mother, first, second].map((task) => stampOf(task.id)));
    expect(new Set(stamps.map((item) => item.stamp)).size).toBe(1);
    expect(stamps[0]?.stamp).not.toBeNull();
    expect((stamps[0]?.stamp ?? '') > (earlierStamp.stamp ?? '')).toBe(true);
    expect(stamps.map((item) => item.revision)).toEqual([2, 2, 2]);
    expect(await stampOf(earlier.id)).toEqual(earlierStamp);
    expect(await activityOf(testDb.db, fx.workspaceId, earlier.id)).toEqual(earlierActivity);
    expect(result.response.archived.map((item) => item.id)).not.toContain(earlier.id);

    expect(await activeTitles()).toEqual(['Another task']);
    expect(await errorOf(core.listSubtasks(fx.ctx, mother.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await core.getTask(fx.ctx, mother.id)).archivedAt).not.toBeNull();
    expect((await core.getTask(fx.ctx, first.id)).archivedAt).not.toBeNull();
    expect((await core.getTask(fx.ctx, outsider.id)).archivedAt).toBeNull();
    expect(await core.getTask(fx.ctx, mother.id)).toMatchObject({ revision: 2, listId: fx.listId });

    const at = stamps[0]?.at?.toISOString() ?? '';
    for (const task of [mother, first, second]) {
      const entries = await activityOf(testDb.db, fx.workspaceId, task.id);
      expect(entries.map((entry) => entry.operation)).toEqual(['create_task', 'archive_task']);
      expect(entries[1]).toMatchObject({ actorId: fx.actorId, before: { archivedAt: null }, after: { archivedAt: at }, revision: 2 });
    }
    expect(await activityOf(testDb.db, fx.workspaceId, outsider.id)).toHaveLength(1);
  });

  it('[core:archive-tree] a subtask requested alone is archived alone and the parent stays active; requested together with the parent it goes only once', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    const other = await create('Other child', { parentTaskId: mother.id });

    const alone = await core.archiveTasks(fx.ctx, archiveInput([child]), 'alone');

    expect(alone.response.archived).toEqual([{ id: child.id, ref: child.ref, parentTaskId: mother.id, revision: 2 }]);
    expect(await fresh(mother)).toMatchObject({ archivedAt: null, revision: 1 });
    expect(await fresh(other)).toMatchObject({ archivedAt: null, revision: 1 });
    expect(await activeTitles()).toEqual(['Parent']);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.title)).toEqual(['Other child']);

    const together = await core.archiveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: 1 }, { taskId: other.id, expectedRevision: 1 }, { taskId: mother.id, expectedRevision: 1 }] }, 'com-a-mae');

    expect(together.response.archived.map((item) => item.id)).toEqual(sorted([mother.id, other.id]));
    expect(together.response.archived.every((item) => item.revision === 2)).toBe(true);
    expect(await stampOf(child.id)).toMatchObject({ revision: 2 });
  });

  it('[core:archive-tree] several roots in the same request, with subtasks, get the same archived_at and the revision of every one goes up once', async () => {
    const one = await create('One');
    const two = await create('Two');
    const kid = await create('Child of two', { parentTaskId: two.id });

    const result = await core.archiveTasks(fx.ctx, archiveInput([two, one]), 'two-roots');

    expect(result.response.archived.map((item) => item.id)).toEqual(sorted([one.id, two.id, kid.id]));
    const stamps = await Promise.all([one, two, kid].map((task) => stampOf(task.id)));
    expect(new Set(stamps.map((item) => item.stamp)).size).toBe(1);
    expect(stamps.map((item) => item.revision)).toEqual([2, 2, 2]);
  });
});

describe('[core:archive-refusals] archive refusals', () => {
  it('[core:archive-refusals] deleted, other-workspace or nonexistent task is not_found, writing nothing, nor in the other requested ones', async () => {
    const ok = await create('Normal');
    const deleted = await create('Deleted one');
    await deleteTask(testDb.db, deleted.id);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId, title: 'Unrelated' });
    const mine = await everything();
    const theirs = await everything(other.workspaceId);

    for (const target of [deleted, foreign, { ...ok, id: TaskId.parse(randomUUID()) }]) {
      expect(await errorOf(core.archiveTasks(fx.ctx, archiveInput([ok, target]), randomUUID()))).toEqual({ kind: 'not_found', resource: 'task' });
    }

    expect(await everything()).toEqual(mine);
    expect(await everything(other.workspaceId)).toEqual(theirs);
  });

  it('[core:archive-refusals] an already archived root is validation task_archived at its position, before checking the revision', async () => {
    const archived = await create('Archived one');
    const fine = await create('Normal');
    await core.archiveTasks(fx.ctx, archiveInput([archived]), 'first');
    const snapshot = await everything();

    const stale = await errorOf(core.archiveTasks(fx.ctx, { tasks: [{ taskId: fine.id, expectedRevision: 1 }, { taskId: archived.id, expectedRevision: 1 }] }, 'again-new'));
    const fresher = await errorOf(core.archiveTasks(fx.ctx, { tasks: [{ taskId: archived.id, expectedRevision: 2 }, { taskId: fine.id, expectedRevision: 1 }] }, 'again-new-2'));

    expect(stale).toEqual({ kind: 'validation', issues: [{ path: ['tasks', 1, 'taskId'], code: 'task_archived' }] });
    expect(fresher).toEqual({ kind: 'validation', issues: [{ path: ['tasks', 0, 'taskId'], code: 'task_archived' }] });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:archive-refusals] a divergent revision in any root is conflict revision and nothing changes, not even the subtasks of the other roots', async () => {
    const mother = await create('Parent');
    await create('Child', { parentTaskId: mother.id });
    const stale = await create('Outdated');
    await core.updateTask(fx.ctx, { taskId: stale.id, expectedRevision: 1, changes: { title: 'Outdated, edited' } }, 'editing');
    const snapshot = await everything();

    expect(await errorOf(core.archiveTasks(fx.ctx, archiveInput([mother, stale]), 'review-old'))).toEqual({ kind: 'conflict', reason: 'revision' });

    expect(await everything()).toEqual(snapshot);
    expect(await activeTitles()).toEqual(['Parent', 'Outdated, edited']);
  });

  it('[core:archive-refusals] a repeated request with another revision is validation duplicate_task; update_task on an archived task still gives task_archived', async () => {
    const task = await create('Task');

    expect(await errorOf(core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }, { taskId: task.id, expectedRevision: 2 }] }, 'repeated'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['tasks', 1, 'taskId'], code: 'duplicate_task' }],
    });

    await core.archiveTasks(fx.ctx, archiveInput([task]), 'archives');
    expect(await errorOf(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 2, changes: { title: 'New' } }, 'editing-archived'))).toMatchObject({
      kind: 'validation',
      issues: [{ code: 'task_archived' }],
    });
  });

  it('[core:archive-refusals] the agent is forbidden before reserving the key, without charging the session and without changing anything', async () => {
    const task = await create('Task');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const snapshot = await everything();

    expect(await errorOf(core.archiveTasks({ ...grant.ctx, sessionId: grant.sessionId }, archiveInput([task]), 'agent'))).toEqual({ kind: 'forbidden' });
    expect(await errorOf(core.archiveTasks({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, archiveInput([task]), 'agent-without-session'))).toEqual({ kind: 'forbidden' });

    expect(await everything()).toEqual(snapshot);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
  });
});

describe('[core:archive-idempotent] archive idempotency and transaction', () => {
  it('[core:archive-idempotent] a repeat returns the stored response without a new activity; the same key with another request is conflict idempotency', async () => {
    const task = await create('Task');
    const other = await create('Other');
    const first = await core.archiveTasks(fx.ctx, archiveInput([task]), 'archive-once');
    const snapshot = await everything();

    const again = await core.archiveTasks(fx.ctx, archiveInput([task, task]), 'archive-once');

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await everything()).toEqual(snapshot);
    expect(await errorOf(core.archiveTasks(fx.ctx, archiveInput([other]), 'archive-once'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:archive-idempotent] a failure in the middle (after changing the rows) undoes everything; without the failure, the same key archives', async () => {
    const mother = await create('Parent');
    await create('Child', { parentTaskId: mother.id });
    const snapshot = await everything();
    await testDb.pool.query('INSERT INTO test_archive_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);

    const error = await errorOf(core.archiveTasks(fx.ctx, archiveInput([mother]), 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(await everything()).toEqual(snapshot);

    await testDb.pool.query('DELETE FROM test_archive_failure');
    expect((await core.archiveTasks(fx.ctx, archiveInput([mother]), 'will-fail')).response.archived).toHaveLength(2);
  });
});

describe('[core:restore-together] restoring the tree', () => {
  it('[core:restore-together] the parent comes back with the subtasks archived with it; the one archived earlier stays; list, status and position intact; revision + 1 and activity', async () => {
    const mother = await create('Parent');
    const first = await create('Child A', { parentTaskId: mother.id });
    const second = await create('Child B', { parentTaskId: mother.id, statusId: fx.statusIds.active });
    const earlier = await create('Child from before', { parentTaskId: mother.id });
    await core.archiveTasks(fx.ctx, archiveInput([earlier]), 'before');
    const places = await Promise.all([mother, first, second].map((task) => taskState(testDb.db, fx.workspaceId, task.id)));
    await core.archiveTasks(fx.ctx, archiveInput([mother]), 'archives');
    const archivedAt = (await stampOf(mother.id)).at?.toISOString() ?? '';

    const result = await core.restoreTasks(fx.ctx, { taskIds: [mother.id] }, 'restore');

    expect(result.replayed).toBe(false);
    expect(result.response.restored).toEqual(
      sorted([mother.id, first.id, second.id]).map((id) => {
        const task = [mother, first, second].find((item) => item.id === id) ?? mother;
        return { id, ref: task.ref, parentTaskId: task.parentTaskId, revision: 3 };
      }),
    );
    const after = await Promise.all([mother, first, second].map((task) => taskState(testDb.db, fx.workspaceId, task.id)));
    for (const [index, state] of after.entries()) {
      expect(state).toMatchObject({ archivedAt: null, revision: 3 });
      expect(state).toMatchObject({
        listId: places[index]?.listId,
        statusId: places[index]?.statusId,
        parentTaskId: places[index]?.parentTaskId,
        position: places[index]?.position,
        title: places[index]?.title,
      });
    }
    expect((await stampOf(earlier.id)).stamp).not.toBeNull();
    expect((await core.listArchivedTasks(fx.ctx, {})).items.map((item) => item.task.title)).toEqual(['Child from before']);
    expect(await activeTitles()).toEqual(['Parent']);
    expect((await core.listSubtasks(fx.ctx, mother.id)).items.map((item) => item.title).sort()).toEqual(['Child A', 'Child B']);

    for (const task of [mother, first, second]) {
      const entries = await activityOf(testDb.db, fx.workspaceId, task.id);
      expect(entries.map((entry) => entry.operation)).toEqual(['create_task', 'archive_task', 'restore_task']);
      expect(entries[2]).toMatchObject({ actorId: fx.actorId, before: { archivedAt }, after: { archivedAt: null }, revision: 3 });
    }
  });

  it('[core:restore-together] the subtask archived alone comes back with the parent active, without touching it; archiving again and restoring again works', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    await core.archiveTasks(fx.ctx, archiveInput([child]), 'archives-child');

    const restored = await core.restoreTasks(fx.ctx, { taskIds: [child.id] }, 'restore-child');

    expect(restored.response.restored).toEqual([{ id: child.id, ref: child.ref, parentTaskId: mother.id, revision: 3 }]);
    expect(await fresh(mother)).toMatchObject({ archivedAt: null, revision: 1 });
    expect(await fresh(child)).toMatchObject({ archivedAt: null, revision: 3, parentTaskId: mother.id });

    await core.archiveTasks(fx.ctx, archiveInput([await fresh(mother)]), 'archives-again-new');
    const again = await core.restoreTasks(fx.ctx, { taskIds: [mother.id] }, 'restores-again-new');

    expect(again.response.restored.map((item) => [item.id, item.revision])).toEqual(sorted([mother.id, child.id]).map((id) => [id, id === mother.id ? 3 : 5]));
    expect((await activityOf(testDb.db, fx.workspaceId, child.id)).map((entry) => entry.operation)).toEqual([
      'create_task',
      'archive_task',
      'restore_task',
      'archive_task',
      'restore_task',
    ]);
    expect(await activeTitles()).toEqual(['Parent']);
  });

  it('[core:restore-together] a subtask requested together with the parent comes back only once', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    await core.archiveTasks(fx.ctx, archiveInput([mother]), 'archives');

    const result = await core.restoreTasks(fx.ctx, { taskIds: [child.id, mother.id, child.id] }, 'restore-the-two');

    expect(result.response.restored.map((item) => [item.id, item.revision])).toEqual(sorted([mother.id, child.id]).map((id) => [id, 3]));
    expect((await activityOf(testDb.db, fx.workspaceId, child.id)).filter((entry) => entry.operation === 'restore_task')).toHaveLength(1);
  });
});

describe('[core:restore-refusals] restore refusals', () => {
  it('[core:restore-refusals] a task that is not archived is validation not_archived at its position, without restoring the others', async () => {
    const active = await create('Active one');
    const archived = await create('Archived one');
    await core.archiveTasks(fx.ctx, archiveInput([archived]), 'archives');
    const snapshot = await everything();

    const error = await errorOf(core.restoreTasks(fx.ctx, { taskIds: [archived.id, active.id] }, 'restore'));

    expect(error).toEqual({ kind: 'validation', issues: [{ path: ['taskIds', 1], code: 'not_archived' }] });
    expect(await everything()).toEqual(snapshot);
  });

  it('[core:restore-refusals] a subtask whose parent is still archived is parent_still_archived; with the parent in the same request, both come back', async () => {
    const mother = await create('Parent');
    const child = await create('Child', { parentTaskId: mother.id });
    const unrelated = await create('No relation');
    await core.archiveTasks(fx.ctx, archiveInput([mother, unrelated]), 'archives');
    const snapshot = await everything();

    expect(await errorOf(core.restoreTasks(fx.ctx, { taskIds: [unrelated.id, child.id] }, 'only-the-child-1'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 1], code: 'parent_still_archived' }],
    });
    expect(await errorOf(core.restoreTasks(fx.ctx, { taskIds: [child.id] }, 'only-the-child-2'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['taskIds', 0], code: 'parent_still_archived' }],
    });
    expect(await everything()).toEqual(snapshot);

    const both = await core.restoreTasks(fx.ctx, { taskIds: [child.id, mother.id] }, 'the-two');
    expect(both.response.restored).toHaveLength(2);
  });

  it('[core:restore-refusals] deleted, other-workspace or nonexistent task is not_found, without restoring the others', async () => {
    const archived = await create('Archived one');
    const deleted = await create('Deleted one');
    await core.archiveTasks(fx.ctx, archiveInput([archived, deleted]), 'archives');
    await deleteTask(testDb.db, deleted.id);
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = await createTaskViaCore(testDb.db, { ...other.ctx, listId: other.listId, title: 'Unrelated' });
    await core.archiveTasks(other.ctx, archiveInput([foreign]), 'archives-foreign');
    const mine = await everything();
    const theirs = await everything(other.workspaceId);

    for (const id of [deleted.id, foreign.id, randomUUID()]) {
      expect(await errorOf(core.restoreTasks(fx.ctx, { taskIds: [archived.id, id] }, randomUUID()))).toEqual({ kind: 'not_found', resource: 'task' });
    }

    expect(await everything()).toEqual(mine);
    expect(await everything(other.workspaceId)).toEqual(theirs);
  });

  it('[core:restore-refusals] the agent is forbidden before reserving the key, without charging the session and without changing anything', async () => {
    const task = await create('Archived one');
    await core.archiveTasks(fx.ctx, archiveInput([task]), 'archives');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usage = await sessionUsage(testDb.db, grant.sessionId);
    const snapshot = await everything();

    expect(await errorOf(core.restoreTasks({ ...grant.ctx, sessionId: grant.sessionId }, { taskIds: [task.id] }, 'agent'))).toEqual({ kind: 'forbidden' });
    expect(await errorOf(core.restoreTasks({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, { taskIds: [task.id] }, 'agent-without-session'))).toEqual({ kind: 'forbidden' });

    expect(await everything()).toEqual(snapshot);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usage);
  });

  it('[core:restore-refusals] a repeat returns the stored response; the same key with another request is conflict idempotency; a failure in the middle undoes everything', async () => {
    const task = await create('Archived one');
    const other = await create('Other');
    await core.archiveTasks(fx.ctx, archiveInput([task, other]), 'archives');
    const first = await core.restoreTasks(fx.ctx, { taskIds: [task.id] }, 'restore-once');
    const snapshot = await everything();

    expect(await core.restoreTasks(fx.ctx, { taskIds: [task.id, task.id] }, 'restore-once')).toEqual({ response: first.response, replayed: true });
    expect(await errorOf(core.restoreTasks(fx.ctx, { taskIds: [other.id] }, 'restore-once'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await everything()).toEqual(snapshot);

    await testDb.pool.query('INSERT INTO test_archive_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);
    const error = await errorOf(core.restoreTasks(fx.ctx, { taskIds: [other.id] }, 'will-fail'));
    expect(error).toMatchObject({ code: 'P0001' });
    expect(await everything()).toEqual(snapshot);
    await testDb.pool.query('DELETE FROM test_archive_failure');
    expect((await core.restoreTasks(fx.ctx, { taskIds: [other.id] }, 'will-fail')).response.restored).toHaveLength(1);
  });
});

describe('[core:plan-actor-and-session] archiving applied by an approved plan', () => {
  it('[core:plan-actor-and-session] the archive activities carry the approving person as actor and the plan session; the archive by the person stays without a session', async () => {
    const now = new Date();
    const parent = await create('Parent');
    const child = await create('Child', { parentTaskId: parent.id });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now });
    const { response: plan } = await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive', taskIds: [parent.id] }, randomUUID(), now);

    const { response } = await core.approvePlan(fx.ctx, plan.id, randomUUID(), now);

    expect(response.plan.outcome).toEqual({ kind: 'applied', operations: 1, tasks: 2, spawnedRefs: [] });
    const archived = await testDb.db
      .select({ itemId: activity.itemId, actorId: activity.actorId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'archive_task')));
    expect(new Set(archived.map((row) => row.itemId))).toEqual(new Set([parent.id, child.id]));
    for (const row of archived) expect(row).toMatchObject({ actorId: fx.actorId, sessionId: grant.sessionId });

    const loose = await create('Loose');
    await core.archiveTasks(fx.ctx, archiveInput([loose]), randomUUID());
    const [personal] = await testDb.db
      .select({ actorId: activity.actorId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.itemId, loose.id), eq(activity.operation, 'archive_task')));
    expect(personal).toEqual({ actorId: fx.actorId, sessionId: null });
  });
});
