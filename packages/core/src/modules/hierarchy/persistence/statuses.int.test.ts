import { conflict, forbidden, notFound, type ListStatus, type ListStatusUsage, type StatusGroup } from '@physalis/contracts';
import { activity, items, statuses, tasks, users } from '@physalis/db';
import {
  addStatus,
  archiveTask,
  createCoreFixture,
  createFakeEmbeddingPort,
  createList,
  deleteTask,
  endSession,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { indexItem } from '../../brain/index.ts';
import { createJobQueue } from '../../../queue/index.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let boss: PgBoss;
let core: ReturnType<typeof createCore>;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  core = createCore(testDb.db, { jobQueue: createJobQueue(boss), indexDebounceSeconds: 0 });
  await testDb.pool.query(`
    CREATE FUNCTION test_fail_status_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.name = 'Caused failure' THEN RAISE EXCEPTION 'caused failure'; END IF;
      IF NEW.name = 'Race caused' THEN RAISE unique_violation USING CONSTRAINT = 'statuses_name_unique_idx'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_fail_status_write BEFORE INSERT OR UPDATE ON statuses FOR EACH ROW EXECUTE FUNCTION test_fail_status_write();
  `);
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the statuses');
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
});

const key = () => `k-${randomUUID()}`;
const DAY_MS = 24 * 60 * 60 * 1000;

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const invalid = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

async function listed(listId: string = fx.listId): Promise<ListStatusUsage[]> {
  return (await core.listStatuses(fx.ctx, listId)).items;
}

async function shape(listId: string = fx.listId): Promise<string[]> {
  return (await listed(listId)).map((status) => `${status.group}:${status.name}${status.isDefault ? '*' : ''}`);
}

async function task(title: string, extra: Record<string, unknown> = {}, listId: string = fx.listId) {
  return (await core.createTask(fx.ctx, { listId, title, ...extra }, key())).response;
}

async function create(name: string, group: StatusGroup, color: ListStatus['color'] = 'purple', listId: string = fx.listId): Promise<ListStatus> {
  return (await core.createStatus(fx.ctx, listId, { name, color, group }, key())).response;
}

async function statusOf(taskId: string): Promise<{ statusId: string; revision: number }> {
  const [row] = await testDb.db
    .select({ statusId: tasks.statusId, revision: items.revision })
    .from(tasks)
    .innerJoin(items, eq(items.id, tasks.itemId))
    .where(eq(tasks.itemId, taskId));
  if (row === undefined) throw new Error('task vanished');
  return row;
}

async function activitiesOf(operation: string) {
  return testDb.db
    .select({ itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, operation)))
    .orderBy(asc(activity.id));
}

async function queued(): Promise<string[]> {
  const result = await testDb.pool.query<{ key: string }>(`SELECT singleton_key AS key FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' ORDER BY singleton_key`);
  return result.rows.map((row) => row.key);
}

async function clearQueue() {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
}

describe('[core:default-status-first-in-group] the default of each group is its first', () => {
  it('[core:default-status-first-in-group] creating goes to the end of the group; reordering to the top, changing group and deleting the first change the default, and the new task goes to the first not_started', async () => {
    const idea = await create('Idea', 'not_started', 'gray');
    expect(idea.isDefault).toBe(false);
    expect(await shape()).toEqual(['not_started:To do*', 'not_started:Idea', 'active:In progress*', 'closed:Done*']);

    const moved = await core.reorderStatus(fx.ctx, fx.listId, idea.id, { beforeStatusId: null, afterStatusId: fx.statusIds.notStarted }, key());
    expect(moved.response).toMatchObject({ id: idea.id, isDefault: true });
    expect(await shape()).toEqual(['not_started:Idea*', 'not_started:To do', 'active:In progress*', 'closed:Done*']);
    expect((await statusOf((await task('Born in Idea')).id)).statusId).toBe(idea.id);
    const hierarchy = await core.getHierarchy(fx.ctx);
    const inHierarchy = hierarchy.spaces.flatMap((space) => space.lists).find((list) => list.id === fx.listId)?.statuses;
    expect(inHierarchy?.filter((status) => status.isDefault).map((status) => status.name)).toEqual(['Idea', 'In progress', 'Done']);

    const regrouped = await core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { group: 'closed' }, key());
    expect(regrouped.response).toMatchObject({ group: 'closed', isDefault: false });
    expect(await shape()).toEqual(['not_started:Idea*', 'not_started:To do', 'closed:Done*', 'closed:In progress']);

    await core.deleteStatus(fx.ctx, fx.listId, idea.id, { targetStatusId: fx.statusIds.notStarted }, key());
    expect(await shape()).toEqual(['not_started:To do*', 'closed:Done*', 'closed:In progress']);
    expect((await statusOf((await task('Back to To do')).id)).statusId).toBe(fx.statusIds.notStarted);
  });
});

describe('[core:status-last-in-group] not_started and closed never become empty', () => {
  it('[core:status-last-in-group] deleting the only not_started or closed and moving the only closed out of the group give last_in_group; active can be emptied', async () => {
    const before = await shape();

    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.notStarted, {}, key()))).toEqual(invalid(['statusId'], 'last_in_group'));
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.closed, {}, key()))).toEqual(invalid(['statusId'], 'last_in_group'));
    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, fx.statusIds.closed, { group: 'active' }, key()))).toEqual(invalid(['group'], 'last_in_group'));
    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, fx.statusIds.notStarted, { group: 'closed' }, key()))).toEqual(invalid(['group'], 'last_in_group'));
    expect(await shape()).toEqual(before);

    expect((await core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, {}, key())).response).toEqual({ id: fx.statusIds.active, movedCount: 0 });
    expect(await shape()).toEqual(['not_started:To do*', 'closed:Done*']);
    await create('Canceled', 'closed', 'red');
    await core.updateStatus(fx.ctx, fx.listId, fx.statusIds.closed, { group: 'active' }, key());
    expect(await shape()).toEqual(['not_started:To do*', 'active:Done*', 'closed:Canceled*']);
  });
});

describe('[core:status-limit] up to 30 statuses per list, checked under lock', () => {
  it('[core:status-limit] the 31st gives status_limit, and two requests together for the last slot let only one through', async () => {
    for (let index = 0; index < 26; index += 1) await create(`Stage ${String(index + 1)}`, 'active');
    expect(await listed()).toHaveLength(29);

    const [first, second] = await Promise.allSettled([create('Slot A', 'active'), create('Slot B', 'active')]);
    const outcomes = [first.status, second.status].sort();
    expect(outcomes).toEqual(['fulfilled', 'rejected']);
    const refused = [first, second].find((result) => result.status === 'rejected');
    expect(refused?.status === 'rejected' && refused.reason instanceof DomainFailure ? refused.reason.error : null).toEqual(invalid([], 'status_limit'));
    expect(await listed()).toHaveLength(30);
    expect(await domainErrorOf(create('One More', 'closed'))).toEqual(invalid([], 'status_limit'));
  });
});

async function insertVolume(count: number, statusId: string): Promise<string[]> {
  const result = await testDb.pool.query<{ id: string }>(
    `WITH new_items AS (
       INSERT INTO items (workspace_id, type, title, ref, author_actor_id)
       SELECT $1, 'task', 'Volume ' || g, 'VOL-' || g, $2 FROM generate_series(1, $3::int) AS g
       RETURNING id
     )
     INSERT INTO tasks (item_id, workspace_id, list_id, status_id, position)
     SELECT id, $1, $4, $5, 'a0' FROM new_items
     RETURNING item_id AS id`,
    [fx.workspaceId, fx.actorId, count, fx.listId, statusId],
  );
  return result.rows.map((row) => row.id).sort();
}

describe('[core:status-delete-with-destination] deleting with tasks moves them all to the target', () => {
  it('[core:status-delete-with-destination] without a target, with its own, from another list or nonexistent is refused without writing anything', async () => {
    await task('In progress', { statusId: fx.statusIds.active });
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const sibling = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Neighbor List' });
    const before = await shape();

    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, {}, key()))).toEqual(invalid(['targetStatusId'], 'destination_required'));
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.active }, key()))).toEqual(
      invalid(['targetStatusId'], 'destination_is_source'),
    );
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: sibling.closed.id }, key()))).toEqual(
      invalid(['targetStatusId'], 'status_outside_list'),
    );
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: other.statusIds.closed }, key()))).toEqual(notFound('status'));
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: randomUUID() }, key()))).toEqual(notFound('status'));
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, fx.listId, sibling.active.id, {}, key()))).toEqual(notFound('status'));
    expect(await domainErrorOf(core.deleteStatus(fx.ctx, other.listId, other.statusIds.active, {}, key()))).toEqual(notFound('list'));
    expect(await shape()).toEqual(before);
    expect(await activitiesOf('delete_status')).toEqual([]);
  });

  it('[core:status-delete-with-destination] 1,000 tasks (archived included) go to the target with revision + 1 and an activity each; the deleted one only changes status; reminders redone and tasks reindexed', async () => {
    const now = new Date();
    const due = new Date(now.getTime() + 30 * DAY_MS).toISOString().slice(0, 10);
    const withReminder = await task('With reminder', { statusId: fx.statusIds.active, dueDate: due });
    const reminder = (await core.createReminder(fx.ctx, withReminder.id, { kind: 'before_due', daysBefore: 1, time: '09:00' }, key(), now)).response;
    expect(reminder.fireAt).not.toBeNull();
    const volume = await insertVolume(998, fx.statusIds.active);
    const [archived, gone] = await Promise.all([task('Archived one', { statusId: fx.statusIds.active }), task('Deleted one', { statusId: fx.statusIds.active })]);
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, gone.id);
    expect((await listed()).find((status) => status.id === fx.statusIds.active)).toMatchObject({ taskCount: 999, archivedCount: 1 });
    await clearQueue();
    const live = [...volume, withReminder.id, archived.id].sort();

    const started = performance.now();
    const deleted = await core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.closed }, key());
    const elapsedMs = Math.round(performance.now() - started);
    console.info(`[measure] delete status with 1,000 tasks: ${String(elapsedMs)} ms`);

    expect(deleted).toEqual({ response: { id: fx.statusIds.active, movedCount: 1000 }, replayed: false });
    expect(elapsedMs).toBeLessThan(60_000);
    const moved = await testDb.db
      .select({ id: items.id, statusId: tasks.statusId, revision: items.revision, deleted: sql<boolean>`${items.deletedAt} is not null` })
      .from(tasks)
      .innerJoin(items, eq(items.id, tasks.itemId))
      .where(eq(tasks.listId, fx.listId))
      .orderBy(asc(items.id));
    expect(moved.every((row) => row.statusId === fx.statusIds.closed)).toBe(true);
    expect(moved.filter((row) => !row.deleted).map((row) => row.id)).toEqual(live);
    expect(moved.filter((row) => !row.deleted).every((row) => row.revision === 2)).toBe(true);
    expect(moved.find((row) => row.id === gone.id)?.revision).toBe(1);

    const perTask = (await activitiesOf('delete_status')).filter((row) => row.itemId !== null);
    expect(perTask).toHaveLength(1000);
    expect(perTask.map((row) => row.itemId).sort()).toEqual(live);
    expect(perTask[0]).toMatchObject({ before: { statusId: fx.statusIds.active }, after: { statusId: fx.statusIds.closed }, revision: 2 });
    const [ofList] = (await activitiesOf('delete_status')).filter((row) => row.itemId === null);
    expect(ofList).toEqual({
      itemId: null,
      before: { id: fx.statusIds.active, listId: fx.listId, name: 'In progress', color: 'blue', group: 'active' },
      after: { targetStatusId: fx.statusIds.closed, movedCount: 1000 },
      revision: null,
    });
    const history = await core.listTaskActivity(fx.ctx, withReminder.id, {});
    expect(history.items.find((entry) => entry.operation === 'delete_status')).toMatchObject({ operation: 'delete_status', changes: [{ field: 'statusId', from: fx.statusIds.active, to: fx.statusIds.closed }] });
    expect((await core.listReminders(fx.ctx, withReminder.id)).items[0]?.fireAt).toBeNull();
    expect(await queued()).toEqual(live);
    expect(await testDb.db.select().from(statuses).where(eq(statuses.id, fx.statusIds.active))).toEqual([]);
  });

  it('[core:status-delete-with-destination] without a live task, the target is optional: only deleted ones go to the first of the same group, and with a target and no tasks nothing moves', async () => {
    const review = await create('Review', 'active');
    const gone = await task('Deleted one', { statusId: review.id });
    await deleteTask(testDb.db, gone.id);
    expect((await listed()).find((status) => status.id === review.id)).toMatchObject({ taskCount: 0, archivedCount: 0 });

    expect((await core.deleteStatus(fx.ctx, fx.listId, review.id, {}, key())).response).toEqual({ id: review.id, movedCount: 0 });
    expect(await statusOf(gone.id)).toEqual({ statusId: fx.statusIds.active, revision: 1 });
    const gone2 = await task('Deleted one 2', { statusId: fx.statusIds.active });
    await deleteTask(testDb.db, gone2.id);
    await testDb.pool.query('UPDATE tasks SET status_id = $1 WHERE item_id = $2', [fx.statusIds.notStarted, gone.id]);
    await core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, {}, key());
    expect((await statusOf(gone2.id)).statusId).toBe(fx.statusIds.notStarted);

    const empty = await create('Empty', 'closed');
    expect((await core.deleteStatus(fx.ctx, fx.listId, empty.id, { targetStatusId: fx.statusIds.closed }, key())).response).toEqual({ id: empty.id, movedCount: 0 });
    expect((await activitiesOf('delete_status')).filter((row) => row.itemId === null).map((row) => row.after)).toEqual([
      { targetStatusId: fx.statusIds.active, movedCount: 0 },
      { targetStatusId: fx.statusIds.notStarted, movedCount: 0 },
      { targetStatusId: fx.statusIds.closed, movedCount: 0 },
    ]);
  });
});

describe('[core:status-delete-no-occurrence] deleting does not create a recurrence occurrence', () => {
  it('[core:status-delete-no-occurrence] a recurring task moved to a closed status does not generate the next occurrence', async () => {
    const due = new Date(Date.now() + 5 * DAY_MS).toISOString().slice(0, 10);
    const recurring = await task('Recurring', { statusId: fx.statusIds.active, dueDate: due });
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key(), new Date());
    const countTasks = async () => (await testDb.db.select({ id: items.id }).from(items).where(and(eq(items.workspaceId, fx.workspaceId), eq(items.type, 'task'), isNull(items.deletedAt)))).length;
    const before = await countTasks();

    const deleted = await core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.closed }, key());

    expect(deleted.response.movedCount).toBe(1);
    expect((await statusOf(recurring.id)).statusId).toBe(fx.statusIds.closed);
    expect(await countTasks()).toBe(before);
    expect(await activitiesOf('spawn_occurrence')).toEqual([]);
    const reopened = await task('Recurring 2', { dueDate: due });
    await core.setTaskRecurrence(fx.ctx, reopened.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, key(), new Date());
    await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'video' } }, key());
    expect(await countTasks()).toBe(before + 1);
    expect(await activitiesOf('spawn_occurrence')).toEqual([]);
  });
});

describe('[core:status-group-change-effects] changing the group changes "My work", search and reminders, without touching the revision', () => {
  it('[core:status-group-change-effects] the status goes to closed: it disappears from "My work" and from the open-tasks search, the reminder loses its time, the tasks reindex; and it comes back', async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const weekStart = new Date(now.getTime() - now.getUTCDay() * DAY_MS).toISOString().slice(0, 10);
    const due = new Date(now.getTime() + 30 * DAY_MS).toISOString().slice(0, 10);
    const review = await create('Review', 'active', 'orange');
    const urgent = await task('Cost spreadsheet', { statusId: review.id, dueDate: today });
    const later = await task('Quarterly report', { statusId: review.id, dueDate: due });
    const reminder = (await core.createReminder(fx.ctx, later.id, { kind: 'before_due', daysBefore: 1, time: '09:00' }, key(), now)).response;
    const myWork = async () => (await core.getMyWork(fx.ctx, today, weekStart)).week.items.map((item) => item.id);
    const search = async (group: StatusGroup) => (await core.searchTasks(fx.ctx, { q: 'spreadsheet', statusGroups: [group] })).items.map((item) => item.id);
    expect(await myWork()).toEqual([urgent.id]);
    expect(await search('active')).toEqual([urgent.id]);
    await clearQueue();

    const closed = await core.updateStatus(fx.ctx, fx.listId, review.id, { group: 'closed' }, key());

    expect(closed.response).toEqual({ id: review.id, name: 'Review', color: 'orange', group: 'closed', isDefault: false });
    expect(await shape()).toEqual(['not_started:To do*', 'active:In progress*', 'closed:Done*', 'closed:Review']);
    expect(await myWork()).toEqual([]);
    expect(await search('active')).toEqual([]);
    expect(await search('closed')).toEqual([urgent.id]);
    expect((await core.listReminders(fx.ctx, later.id)).items[0]?.fireAt).toBeNull();
    expect([await statusOf(urgent.id), await statusOf(later.id)].map((row) => row.revision)).toEqual([1, 1]);
    expect(await queued()).toEqual([urgent.id, later.id].sort());
    expect(await activitiesOf('update_status')).toEqual([
      { itemId: null, before: { id: review.id, listId: fx.listId, group: 'active' }, after: { id: review.id, listId: fx.listId, group: 'closed' }, revision: null },
    ]);
    expect(await activitiesOf('spawn_occurrence')).toEqual([]);

    await clearQueue();
    await core.updateStatus(fx.ctx, fx.listId, review.id, { name: 'In review' }, key());
    expect(await queued()).toEqual([urgent.id, later.id].sort());
    await clearQueue();
    await core.updateStatus(fx.ctx, fx.listId, review.id, { color: 'pink' }, key());
    expect(await queued()).toEqual([]);
    const same = await core.updateStatus(fx.ctx, fx.listId, review.id, { name: 'In review', color: 'pink', group: 'closed' }, key());
    expect(same.response).toMatchObject({ name: 'In review', color: 'pink' });
    expect((await activitiesOf('update_status')).map((row) => row.after)).toEqual([
      { id: review.id, listId: fx.listId, group: 'closed' },
      { id: review.id, listId: fx.listId, name: 'In review' },
      { id: review.id, listId: fx.listId, color: 'pink' },
    ]);

    await core.updateStatus(fx.ctx, fx.listId, review.id, { group: 'active' }, key());
    expect(await myWork()).toEqual([urgent.id]);
    expect((await core.listReminders(fx.ctx, later.id)).items[0]?.fireAt).toBe(reminder.fireAt);
  });

  it('[core:status-group-change-effects] a repeated name (ignoring case) is name_taken; changing only the case of its own name counts; a status from another list is not_found', async () => {
    const sibling = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Neighbor List' });

    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { name: 'DONE' }, key()))).toEqual(invalid(['name'], 'name_taken'));
    expect(await domainErrorOf(create('to do', 'closed'))).toEqual(invalid(['name'], 'name_taken'));
    expect((await core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { name: 'IN PROGRESS' }, key())).response.name).toBe('IN PROGRESS');
    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, sibling.active.id, { name: 'Another' }, key()))).toEqual(notFound('status'));
    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, {}, key()))).toEqual(invalid([], 'empty_changes'));
    expect((await create('Done 2', 'closed', 'green', sibling.list.id)).name).toBe('Done 2');
  });

  it('[core:status-group-change-effects] the name index violation coming from the database becomes name_taken, and another database failure comes out as PersistenceError, without writing', async () => {
    expect(await domainErrorOf(create('Race caused', 'active'))).toEqual(invalid(['name'], 'name_taken'));
    expect(await domainErrorOf(core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { name: 'Race caused' }, key()))).toEqual(invalid(['name'], 'name_taken'));
    const failure = await core.createStatus(fx.ctx, fx.listId, { name: 'Caused failure', color: 'red', group: 'active' }, key()).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PersistenceError);
    const updateFailure = await core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { name: 'Caused failure' }, key()).then(
      () => null,
      (error: unknown) => error,
    );
    expect(updateFailure).toBeInstanceOf(PersistenceError);
    expect(await shape()).toEqual(['not_started:To do*', 'active:In progress*', 'closed:Done*']);
  });
});

describe('[core:status-reorder-conflict] reordering within the group', () => {
  it('[core:status-reorder-conflict] a neighbor from another group, deleted, the status itself or out of order gives conflict order; dropping it in the same place writes nothing', async () => {
    const [a, b] = [await create('A', 'active'), await create('B', 'active')];
    const reorder = (statusId: string, beforeStatusId: string | null, afterStatusId: string | null) =>
      core.reorderStatus(fx.ctx, fx.listId, statusId, { beforeStatusId, afterStatusId }, key());

    expect(await domainErrorOf(reorder(a.id, fx.statusIds.closed, null))).toEqual(conflict('order'));
    expect(await domainErrorOf(reorder(a.id, null, randomUUID()))).toEqual(conflict('order'));
    expect(await domainErrorOf(reorder(a.id, a.id, null))).toEqual(conflict('order'));
    expect(await domainErrorOf(reorder(a.id, b.id, fx.statusIds.active))).toEqual(conflict('order'));
    expect(await domainErrorOf(reorder(randomUUID(), null, null))).toEqual(notFound('status'));

    expect((await reorder(b.id, null, null)).response).toMatchObject({ id: b.id, isDefault: false });
    expect(await activitiesOf('reorder_status')).toEqual([]);

    expect((await reorder(b.id, null, fx.statusIds.active)).response.isDefault).toBe(true);
    expect(await shape()).toEqual(['not_started:To do*', 'active:B*', 'active:In progress', 'active:A', 'closed:Done*']);
    await reorder(b.id, fx.statusIds.active, a.id);
    expect(await shape()).toEqual(['not_started:To do*', 'active:In progress*', 'active:B', 'active:A', 'closed:Done*']);
    expect((await activitiesOf('reorder_status')).map((row) => row.after)).toEqual([
      expect.objectContaining({ id: b.id, beforeStatusId: null, afterStatusId: fx.statusIds.active }),
      expect.objectContaining({ id: b.id, beforeStatusId: fx.statusIds.active, afterStatusId: a.id }),
    ]);
  });

  it('[core:status-reorder-conflict] with no gap between the neighbors (equal positions, from old data), the group is renumbered in the new order', async () => {
    const x = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'a3', name: 'X' });
    const y = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'a3', name: 'Y' });
    const [low, high] = [x, y].sort((p, q) => (p.id < q.id ? -1 : 1));
    if (low === undefined || high === undefined) throw new Error('statuses missing');

    await core.reorderStatus(fx.ctx, fx.listId, fx.statusIds.closed, { beforeStatusId: low.id, afterStatusId: high.id }, key());

    const closedRows = await testDb.db
      .select({ id: statuses.id, position: statuses.position })
      .from(statuses)
      .where(and(eq(statuses.listId, fx.listId), eq(statuses.group, 'closed')))
      .orderBy(asc(statuses.position), asc(statuses.id));
    expect(closedRows.map((row) => row.id)).toEqual([low.id, fx.statusIds.closed, high.id]);
    expect(closedRows.map((row) => row.position)).toEqual(['a0', 'a1', 'a2']);
    expect((await listed()).find((status) => status.id === low.id)?.isDefault).toBe(true);
  });
});

describe('[core:status-replace-by-template] applying a template', () => {
  it('[core:status-replace-by-template] same name and group keeps the id with new color and position; the others leave and the tasks go to the first of the group', async () => {
    const todo = await task('To do');
    const doing = await task('Doing', { statusId: fx.statusIds.active });
    const done = await task('Done', { statusId: fx.statusIds.closed });

    const kanban = await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'kanban' } }, key());
    expect(kanban.response.movedCount).toBe(0);
    expect(kanban.response.items.map((status) => `${status.group}:${status.name}:${status.color}${status.isDefault ? '*' : ''}`)).toEqual([
      'not_started:Backlog:gray*',
      'not_started:To do:brown',
      'active:In progress:blue*',
      'active:In review:purple',
      'closed:Done:green*',
    ]);
    expect(kanban.response.items.find((status) => status.name === 'To do')?.id).toBe(fx.statusIds.notStarted);
    expect(await statusOf(todo.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 1 });

    await clearQueue();
    const video = await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'video' } }, key());
    const byName = new Map(video.response.items.map((status) => [status.name, status.id]));
    expect(video.response.movedCount).toBe(3);
    expect(await shape()).toEqual([
      'not_started:Idea*',
      'active:Script*',
      'active:Recording',
      'active:Editing',
      'active:Review',
      'active:Scheduled',
      'closed:Published*',
    ]);
    expect(await statusOf(todo.id)).toEqual({ statusId: byName.get('Idea'), revision: 2 });
    expect(await statusOf(doing.id)).toEqual({ statusId: byName.get('Script'), revision: 2 });
    expect(await statusOf(done.id)).toEqual({ statusId: byName.get('Published'), revision: 2 });
    expect((await activitiesOf('replace_statuses')).filter((row) => row.itemId === done.id)).toEqual([
      { itemId: done.id, before: { statusId: fx.statusIds.closed }, after: { statusId: byName.get('Published') }, revision: 2 },
    ]);
    const [, ofList] = (await activitiesOf('replace_statuses')).filter((row) => row.itemId === null);
    expect(ofList?.after).toMatchObject({ listId: fx.listId, source: { kind: 'template', templateId: 'video' }, movedCount: 3 });
    expect(await queued()).toEqual([todo.id, doing.id, done.id].sort());
    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'scrum' } }, key()))).toEqual(
      invalid(['source', 'templateId'], 'unknown_template'),
    );
  });

  it('[core:status-replace-by-template] the kept status that only changes case gets the template name and its tasks reindex', async () => {
    await core.updateStatus(fx.ctx, fx.listId, fx.statusIds.notStarted, { name: 'TO DO' }, key());
    const todo = await task('To do');
    await clearQueue();

    await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'kanban' } }, key());

    expect((await listed()).find((status) => status.id === fx.statusIds.notStarted)?.name).toBe('To do');
    expect(await queued()).toEqual([todo.id]);
    expect(await statusOf(todo.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 1 });
  });
});

describe('[core:status-template-locale] the statuses renamed to another language', () => {
  it('[core:status-template-locale] reapplying the template after changing language reindexes the tasks of the renamed statuses', async () => {
    await testDb.db.update(users).set({ locale: 'pt-BR' });
    await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'default' } }, key());
    expect((await listed()).map((status) => status.name)).toEqual(['Para fazer', 'Em andamento', 'Concluída']);
    const todo = await task('To do');
    await clearQueue();
    await testDb.db.update(users).set({ locale: 'en' });

    const { response } = await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'default' } }, key());

    expect(response.movedCount).toBe(0);
    expect((await listed()).map((status) => status.name)).toEqual(['To do', 'In progress', 'Done']);
    expect(await queued()).toEqual([todo.id]);
    expect(await statusOf(todo.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 1 });
  });
});

describe('[core:status-copy-from-list] copying the statuses of another list', () => {
  it('[core:status-copy-from-list] copies names, colors and groups in order; the list itself is same_list; one from another workspace or archived is not_found', async () => {
    const source = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Videos' });
    await core.replaceStatuses(fx.ctx, source.list.id, { source: { kind: 'template', templateId: 'video' } }, key());
    await core.updateStatus(fx.ctx, source.list.id, (await listed(source.list.id))[1]?.id ?? '', { color: 'red' }, key());
    const doing = await task('Doing', { statusId: fx.statusIds.active });

    const copied = await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: source.list.id } }, key());

    const original = await listed(source.list.id);
    expect(copied.response.items.map(({ name, color, group, isDefault }) => ({ name, color, group, isDefault }))).toEqual(
      original.map(({ name, color, group, isDefault }) => ({ name, color, group, isDefault })),
    );
    expect(copied.response.items.map((status) => status.id)).not.toContain(original[0]?.id);
    expect(copied.response.movedCount).toBe(1);
    expect((await statusOf(doing.id)).statusId).toBe(copied.response.items[1]?.id);

    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: fx.listId } }, key()))).toEqual(invalid(['source', 'listId'], 'same_list'));
    const other = await createCoreFixture(testDb.db, 'Another workspace of the copy');
    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: other.listId } }, key()))).toEqual(notFound('list'));
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [source.list.id]);
    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: source.list.id } }, key()))).toEqual(notFound('list'));
  });

  it('[core:status-copy-from-list] a group with a live task and no status in the new set is status_mapping; with only the deleted one, it goes to the first not_started', async () => {
    const source = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'No active' });
    await core.deleteStatus(fx.ctx, source.list.id, source.active.id, {}, key());
    const archivedDoing = await task('Archived one', { statusId: fx.statusIds.active });
    await archiveTask(testDb.db, archivedDoing.id);
    const before = await shape();

    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: source.list.id } }, key()))).toEqual(invalid(['source'], 'status_mapping'));
    expect(await shape()).toEqual(before);

    await deleteTask(testDb.db, archivedDoing.id);
    const copied = await core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: source.list.id } }, key());
    expect(copied.response.movedCount).toBe(0);
    expect(await shape()).toEqual(['not_started:To do*', 'closed:Done*']);
    expect(await statusOf(archivedDoing.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 1 });
  });

  it('[core:status-copy-from-list] the source set without closed is last_in_group, and above the limit is status_limit', async () => {
    const source = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Source crooked' });
    await testDb.pool.query('UPDATE statuses SET "group" = $1, is_default = false WHERE id = $2', ['active', source.closed.id]);
    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: source.list.id } }, key()))).toEqual(invalid(['source'], 'last_in_group'));

    const crowded = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Source full' });
    for (let index = 0; index < 28; index += 1) {
      await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: crowded.list.id, group: 'active', position: `b${String(index).padStart(2, '0')}`, name: `Stage ${String(index)}` });
    }
    expect(await domainErrorOf(core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: crowded.list.id } }, key()))).toEqual(invalid([], 'status_limit'));
  });
});

describe('[core:status-delete-race-update-task] deleting and update_task together, in both orders, without deadlock', () => {
  const waitLocks = (count: number, description: string) =>
    waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= count, { timeoutMs: 15_000, description });

  it('[core:status-delete-race-update-task] the delete arrives first: the update_task that takes a task to the deleted status waits and gets not_found, never a database error', async () => {
    const inDoomed = await task('In review', { statusId: fx.statusIds.active });
    const outside = await task('Outside');
    const blocker = await holdLock(testDb.db, (tx) => tx.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.itemId, inDoomed.id)).for('no key update'));
    const deleting = core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.closed }, key());
    await waitLocks(1, 'the delete waits for the task locked');
    const updating = core.updateTask(fx.ctx, { taskId: outside.id, expectedRevision: 1, changes: { statusId: fx.statusIds.active } }, key());
    await waitLocks(2, 'the update_task waits for the locked status');
    await blocker.release();

    expect((await deleting).response).toEqual({ id: fx.statusIds.active, movedCount: 1 });
    expect(await domainErrorOf(updating)).toEqual(notFound('status'));
    expect(await statusOf(outside.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 1 });
    expect(await statusOf(inDoomed.id)).toEqual({ statusId: fx.statusIds.closed, revision: 2 });
  });

  it('[core:status-delete-race-update-task] the update_task arrives first: the delete waits, and the task that it took to the status also goes to the target', async () => {
    const due = new Date(Date.now() + 30 * DAY_MS).toISOString().slice(0, 10);
    const target = await task('Going to review', { dueDate: due });
    const reminder = (await core.createReminder(fx.ctx, target.id, { kind: 'before_due', daysBefore: 1, time: '09:00' }, key(), new Date())).response;
    const blocker = await holdLock(testDb.db, (tx) => tx.execute(sql`select id from reminders where id = ${reminder.id} for update`));
    const updating = core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: 1, changes: { statusId: fx.statusIds.active, dueDate: null } }, key());
    await waitLocks(1, 'the update_task waits for the locked reminder');
    const deleting = core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.closed }, key());
    await waitLocks(2, 'the delete waits for the update_task');
    await blocker.release();

    expect((await updating).response.revision).toBe(2);
    expect((await deleting).response).toEqual({ id: fx.statusIds.active, movedCount: 1 });
    expect(await statusOf(target.id)).toEqual({ statusId: fx.statusIds.closed, revision: 3 });
  });

  it('[core:status-delete-race-update-task] an update_task on a task already in the deleted status, without changing status, finishes before the delete, without deadlock', async () => {
    const held = await task('Stuck', { statusId: fx.statusIds.active });
    const edited = await task('Edited', { statusId: fx.statusIds.active });
    const blocker = await holdLock(testDb.db, (tx) => tx.select({ id: tasks.itemId }).from(tasks).where(eq(tasks.itemId, held.id)).for('no key update'));
    const deleting = core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.notStarted }, key());
    await waitLocks(1, 'the delete waits for the task locked');
    const updated = await core.updateTask(fx.ctx, { taskId: edited.id, expectedRevision: 1, changes: { statusId: fx.statusIds.active, priority: 'high' } }, key());
    await blocker.release();

    expect(updated.response.revision).toBe(2);
    expect((await deleting).response).toEqual({ id: fx.statusIds.active, movedCount: 2 });
    expect(await statusOf(edited.id)).toEqual({ statusId: fx.statusIds.notStarted, revision: 3 });
  });
});

describe('[core:status-idempotency] the five writes are idempotent and only the person\'s', () => {
  it('[core:status-idempotency] the same key returns the stored response without writing again; another request with the key is conflict idempotency', async () => {
    const sibling = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Source' });
    const writes: [string, () => Promise<{ response: unknown; replayed: boolean }>, () => Promise<unknown>][] = [
      ['create_status', () => core.createStatus(fx.ctx, fx.listId, { name: 'Idea', color: 'gray', group: 'not_started' }, 'k-create'), () => core.createStatus(fx.ctx, fx.listId, { name: 'Other', color: 'gray', group: 'not_started' }, 'k-create')],
      ['update_status', () => core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { color: 'red' }, 'k-edit'), () => core.updateStatus(fx.ctx, fx.listId, fx.statusIds.active, { color: 'teal' }, 'k-edit')],
      [
        'reorder_status',
        () => core.reorderStatus(fx.ctx, fx.listId, fx.statusIds.notStarted, { beforeStatusId: null, afterStatusId: null }, 'k-order'),
        () => core.reorderStatus(fx.ctx, fx.listId, fx.statusIds.active, { beforeStatusId: null, afterStatusId: null }, 'k-order'),
      ],
      ['replace_statuses', () => core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'list', listId: sibling.list.id } }, 'k-swap'), () => core.replaceStatuses(fx.ctx, fx.listId, { source: { kind: 'template', templateId: 'video' } }, 'k-swap')],
      ['delete_status', () => core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, {}, 'k-delete'), () => core.deleteStatus(fx.ctx, fx.listId, fx.statusIds.active, { targetStatusId: fx.statusIds.closed }, 'k-delete')],
    ];
    for (const [operation, write, other] of writes) {
      const first = await write();
      const count = (await activitiesOf(operation)).length;
      const again = await write();
      expect(again, operation).toEqual({ response: first.response, replayed: true });
      expect(first.replayed, operation).toBe(false);
      expect((await activitiesOf(operation)).length, operation).toBe(count);
      expect(await domainErrorOf(other()), operation).toEqual(conflict('idempotency'));
    }
  });

  it('[core:status-idempotency] the agent gets forbidden on every write, before reserving the key; the read applies to it', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const before = await shape();
    const refusals = [
      () => core.createStatus(grant.ctx, fx.listId, { name: 'Agent', color: 'gray', group: 'active' }, 'agent-1'),
      () => core.updateStatus(grant.ctx, fx.listId, fx.statusIds.active, { name: 'Agent' }, 'agent-2'),
      () => core.reorderStatus(grant.ctx, fx.listId, fx.statusIds.active, { beforeStatusId: null, afterStatusId: null }, 'agent-3'),
      () => core.deleteStatus(grant.ctx, fx.listId, fx.statusIds.active, {}, 'agent-4'),
      () => core.replaceStatuses(grant.ctx, fx.listId, { source: { kind: 'template', templateId: 'video' } }, 'agent-5'),
    ];
    for (const refusal of refusals) expect(await domainErrorOf(refusal())).toEqual(forbidden());
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.actorId === grant.ctx.actorId)).toEqual([]);
    expect(await shape()).toEqual(before);
    expect((await core.listStatuses(grant.ctx, fx.listId)).items).toHaveLength(3);
  });

  it('[core:status-idempotency] the refusal in the middle undoes the key reservation: the same key is free for the corrected request', async () => {
    expect(await domainErrorOf(core.createStatus(fx.ctx, fx.listId, { name: 'Done', color: 'gray', group: 'active' }, 'k-refusal'))).toEqual(invalid(['name'], 'name_taken'));
    expect((await core.createStatus(fx.ctx, fx.listId, { name: 'New', color: 'gray', group: 'active' }, 'k-refusal')).replayed).toBe(false);
  });
});

describe('listStatuses: reading the statuses with their usage', () => {
  it('counts visible and archived (subtasks and closed included, deleted out); an archived, nonexistent or other-workspace list is not_found', async () => {
    const parent = await task('Parent');
    await task('Child', { parentTaskId: parent.id });
    const archived = await task('Archived one');
    await archiveTask(testDb.db, archived.id);
    const gone = await task('Deleted one', { statusId: fx.statusIds.closed });
    await deleteTask(testDb.db, gone.id);
    const other = await createCoreFixture(testDb.db, 'Another workspace of the reading');

    expect((await listed()).map(({ name, taskCount, archivedCount }) => ({ name, taskCount, archivedCount }))).toEqual([
      { name: 'To do', taskCount: 2, archivedCount: 1 },
      { name: 'In progress', taskCount: 0, archivedCount: 0 },
      { name: 'Done', taskCount: 0, archivedCount: 0 },
    ]);
    expect(await domainErrorOf(core.listStatuses(fx.ctx, other.listId))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.listStatuses(fx.ctx, 'not-a-uuid'))).toEqual(notFound('list'));
    await testDb.pool.query('UPDATE lists SET archived_at = now() WHERE id = $1', [fx.listId]);
    expect(await domainErrorOf(core.listStatuses(fx.ctx, fx.listId))).toEqual(notFound('list'));
    expect(await domainErrorOf(create('In the archived', 'active'))).toEqual(notFound('list'));
  });
});

describe('[core:ai-context-status-order] the AI context of the list orders the statuses by group, position and id', () => {
  it('[core:ai-context-status-order] a closed with a lower position than the not_started still comes after it', async () => {
    const early = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'closed', position: 'A0', name: 'Canceled' });
    const review = await addStatus(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, group: 'active', position: 'b0', name: 'Review' });

    const context = await core.getListAiContext(fx.ctx, fx.listId);

    expect(context.statuses.map((status) => status.id)).toEqual([fx.statusIds.notStarted, fx.statusIds.active, review.id, early.id, fx.statusIds.closed]);
  });
});

describe('[core:status-vector-reuse] renaming or changing the group publishes a new generation without embedding again', () => {
  it('[core:status-vector-reuse] the name and group of the status are only in the metadata: the provider is not called again', async () => {
    const review = await create('In review', 'active', 'orange');
    const subject = await task('Script of episode 12', { statusId: review.id });
    const port = createFakeEmbeddingPort({ local: null });
    expect(await indexItem(testDb.db, fx.workspaceId, subject.id, { embedding: port })).toBe('published');
    expect(port.calls).toHaveLength(1);

    await core.updateStatus(fx.ctx, fx.listId, review.id, { name: 'Final review' }, key());
    expect(await indexItem(testDb.db, fx.workspaceId, subject.id, { embedding: port })).toBe('published');
    await core.updateStatus(fx.ctx, fx.listId, review.id, { group: 'closed' }, key());
    expect(await indexItem(testDb.db, fx.workspaceId, subject.id, { embedding: port })).toBe('published');

    expect(port.calls).toHaveLength(1);
    const latest = await testDb.pool.query("SELECT metadata->>'status' AS status, metadata->>'statusGroup' AS \"statusGroup\", embedding IS NOT NULL AS embedded FROM chunks WHERE item_id = $1", [subject.id]);
    expect(latest.rows).toEqual([{ status: 'Final review', statusGroup: 'closed', embedded: true }]);
  });
});

describe('[core:status-undo-deleted-status] undoing against a status deleted after the write', () => {
  it('[core:status-undo-deleted-status] undoing the move: the task whose previous status was deleted stays, without error', async () => {
    const draft = await create('Draft', 'active', 'gray');
    const subject = await task('Pilot episode', { statusId: draft.id });
    const { list: other } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const moved = (await core.moveTasks(fx.ctx, { tasks: [{ taskId: subject.id, expectedRevision: subject.revision }], toListId: other.id }, key())).response.moved;
    await core.deleteStatus(fx.ctx, fx.listId, draft.id, {}, key());
    const before = await statusOf(subject.id);

    const undone = await core.undoMoveTasks(fx.ctx, { moves: moved.map((item) => ({ taskId: item.id, revision: item.revision })) }, key());

    expect(undone.response.items).toEqual([{ id: subject.id, ref: subject.ref, effect: 'kept', reason: 'changed_after_move' }]);
    expect(await statusOf(subject.id)).toEqual(before);
  });

  it('[core:status-undo-deleted-status] undoing the batch: the task whose previous status was deleted stays; the other one, with its status, comes back', async () => {
    const draft = await create('Draft', 'active', 'gray');
    const lonely = await task('Loose Script', { statusId: draft.id });
    const kept = await task('Script in progress', { statusId: fx.statusIds.active });
    const bulk = await core.bulkUpdateTasks(
      fx.ctx,
      { tasks: [lonely, kept].map((item) => ({ taskId: item.id, expectedRevision: item.revision })), changes: { statusId: fx.statusIds.closed } },
      key(),
    );
    await core.deleteStatus(fx.ctx, fx.listId, draft.id, {}, key());

    const undone = await core.undoBulkUpdateTasks(fx.ctx, { steps: bulk.response.changed.map((item) => ({ taskId: item.id, revision: item.revision })) }, key());

    const effects = new Map(undone.response.items.map((item) => [item.id, [item.effect, item.reason]]));
    expect(effects.get(lonely.id)).toEqual(['kept', 'changed_after_bulk']);
    expect(effects.get(kept.id)).toEqual(['restored', null]);
    expect(await statusOf(lonely.id)).toEqual({ statusId: fx.statusIds.closed, revision: 2 });
    expect((await statusOf(kept.id)).statusId).toBe(fx.statusIds.active);
  });

  it('[core:status-undo-deleted-status] undoing the session: the preview and the application leave the task (preserve) when the previous status was deleted', async () => {
    const draft = await create('Draft', 'active', 'gray');
    const subject = await task('Agenda of the week', { statusId: draft.id });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.updateTask(grant.ctx, { taskId: subject.id, expectedRevision: subject.revision, changes: { statusId: fx.statusIds.closed } }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await core.deleteStatus(fx.ctx, fx.listId, draft.id, {}, key());

    const expected = { itemId: subject.id, ref: subject.ref, title: 'Agenda of the week', effect: 'preserve', reason: 'changed_after_session', detail: null };
    expect((await core.previewUndoAgentSession(fx.ctx, grant.sessionId)).items).toEqual([expected]);
    expect((await core.undoAgentSession(fx.ctx, grant.sessionId, key())).response.items).toEqual([expected]);
    expect(await statusOf(subject.id)).toEqual({ statusId: fx.statusIds.closed, revision: 2 });
  });
});
