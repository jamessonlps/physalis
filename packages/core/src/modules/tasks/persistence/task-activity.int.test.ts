import { ListTaskActivityOutput } from '@physalis/contracts';
import {
  archiveTask,
  createCoreFixture,
  createTaskViaCore,
  deleteTask,
  grantAgentSession,
  type AgentGrant,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { listTaskActivity } from './task-activity.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';
import { updateTask } from './update-task.ts';

let testDb: TestDb;
let fx: CoreFixture;
let agentGrant: AgentGrant;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the history');
  agentGrant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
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

let keyCounter = 0;
const nextKey = () => `history-${String(++keyCounter)}`;

const agentCtx = () => agentGrant.ctx;

async function insertActivity(
  taskId: string,
  createdAt: string,
  extra: { operation?: string; before?: unknown; after?: unknown; revision?: number } = {},
): Promise<void> {
  await testDb.db.execute(sql`
    insert into activity (workspace_id, actor_id, operation, item_id, before, after, revision, created_at)
    values (${fx.workspaceId}, ${fx.actorId}, ${extra.operation ?? 'update_task'}, ${taskId},
      ${JSON.stringify(extra.before ?? {})}::jsonb, ${JSON.stringify(extra.after ?? { title: 'x' })}::jsonb,
      ${extra.revision ?? 2}, ${createdAt}::timestamptz)`);
}

describe('[core:activity-history] task activity history', () => {
  it('[core:activity-history] create and updates by the user and agent actors, from the oldest to the newest, with the changes of each one', async () => {
    const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: 'Plan ahead', descriptionMd: 'Details' }, nextKey());
    await updateTask(
      testDb.db,
      fx.ctx,
      { taskId: created.id, expectedRevision: 1, changes: { title: 'Plan the trip', priority: 'urgent' } },
      nextKey(),
    );
    await updateTask(
      testDb.db,
      agentCtx(),
      {
        taskId: created.id,
        expectedRevision: 2,
        changes: { statusId: fx.statusIds.active, assigneeActorId: fx.agentActorId, dueDate: '2026-12-01', estimateMinutes: 45 },
      },
      nextKey(),
    );
    await updateTask(
      testDb.db,
      fx.ctx,
      { taskId: created.id, expectedRevision: 3, changes: { priority: null, dueDate: null, descriptionMd: 'New details' } },
      nextKey(),
    );

    const history = await listTaskActivity(testDb.db, fx.ctx, created.id, {});

    expect(history.nextCursor).toBeNull();
    expect(history.items.map((entry) => [entry.operation, entry.revision])).toEqual([
      ['create_task', 1],
      ['update_task', 2],
      ['update_task', 3],
      ['update_task', 4],
    ]);
    expect(history.items.map((entry) => entry.actor)).toEqual([
      { id: fx.actorId, kind: 'user', name: 'Test person' },
      { id: fx.actorId, kind: 'user', name: 'Test person' },
      { id: fx.agentActorId, kind: 'agent', name: 'Test agent' },
      { id: fx.actorId, kind: 'user', name: 'Test person' },
    ]);
    expect(history.items.map((entry) => entry.changes)).toEqual([
      [],
      [
        { field: 'title', from: 'Plan ahead', to: 'Plan the trip' },
        { field: 'priority', from: null, to: 'urgent' },
      ],
      [
        { field: 'statusId', from: fx.statusIds.notStarted, to: fx.statusIds.active },
        { field: 'dueDate', from: null, to: '2026-12-01' },
        { field: 'assigneeActorId', from: null, to: fx.agentActorId },
        { field: 'estimateMinutes', from: null, to: 45 },
      ],
      [
        { field: 'descriptionMd', from: 'Details', to: 'New details' },
        { field: 'priority', from: 'urgent', to: null },
        { field: 'dueDate', from: '2026-12-01', to: null },
      ],
    ]);
    const instants = history.items.map((entry) => entry.createdAt);
    expect([...instants].sort()).toEqual(instants);
    expect(new Set(instants).size).toBe(4);
    expect(ListTaskActivityOutput.parse(history)).toEqual(history);
  });

  it('[core:activity-history] an update with no effect does not show up, and only the activities of the task itself come in', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Quiet' });
    const other = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Other' });
    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'Quiet' } }, nextKey());
    await updateTask(testDb.db, fx.ctx, { taskId: other.id, expectedRevision: 1, changes: { title: 'Other changed' } }, nextKey());

    const history = await listTaskActivity(testDb.db, fx.ctx, task.id, {});

    expect(history.items.map((entry) => entry.operation)).toEqual(['create_task']);
  });

  it('[core:activity-history] paginates by keyset without repeating or skipping, and a new activity between the pages shows up at the end', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'v0' });
    for (let revision = 1; revision <= 5; revision += 1) {
      await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: revision, changes: { title: `v${String(revision)}` } }, nextKey());
    }

    const first = await listTaskActivity(testDb.db, fx.ctx, task.id, { limit: 2 });
    await updateTask(testDb.db, fx.ctx, { taskId: task.id, expectedRevision: 6, changes: { title: 'v6' } }, nextKey());
    const second = await listTaskActivity(testDb.db, fx.ctx, task.id, { limit: 2, cursor: first.nextCursor });
    const third = await listTaskActivity(testDb.db, fx.ctx, task.id, { limit: 2, cursor: second.nextCursor });
    const fourth = await listTaskActivity(testDb.db, fx.ctx, task.id, { limit: 2, cursor: third.nextCursor });

    const revisionsOf = (page: ListTaskActivityOutput) => page.items.map((entry) => entry.revision);
    expect([revisionsOf(first), revisionsOf(second), revisionsOf(third), revisionsOf(fourth)]).toEqual([[1, 2], [3, 4], [5, 6], [7]]);
    expect([first.nextCursor === null, second.nextCursor === null, third.nextCursor === null, fourth.nextCursor === null]).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });

  it('[core:activity-history] the cursor keeps the instant in microseconds: activities of the same millisecond, and of the same instant, neither repeat nor get lost', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Precision' });
    const instants = [
      '2031-01-01 12:00:00.000100+00',
      '2031-01-01 12:00:00.000200+00',
      '2031-01-01 12:00:00.000200+00',
      '2031-01-01 12:00:00.000300+00',
      '2031-01-01 12:00:00.123456+00',
    ];
    for (const [index, instant] of instants.entries()) {
      await insertActivity(task.id, instant, { revision: index + 2, after: { title: `t${String(index)}` } });
    }

    const everything = await listTaskActivity(testDb.db, fx.ctx, task.id, {});
    const pages = [];
    let cursor: string | null = null;
    do {
      const page: ListTaskActivityOutput = await listTaskActivity(testDb.db, fx.ctx, task.id, { limit: 1, cursor });
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor !== null && pages.length < 20);

    const inserted = everything.items.filter((entry) => entry.changes.length > 0).map((entry) => entry.changes[0]?.to);
    expect(inserted).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(pages.flatMap((page) => page.items.map((entry) => entry.id))).toEqual(everything.items.map((entry) => entry.id));
    expect(pages).toHaveLength(6);
    expect(everything.items[0]?.operation).toBe('create_task');
  });

  it('[core:activity-history] an unknown operation comes in without changes, and update_task data outside the format becomes PersistenceError without leaking the content', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Strange one' });
    await insertActivity(task.id, '2031-02-01 10:00:00+00', { operation: 'move_task', before: { listId: 'a' }, after: { listId: 'b' } });

    expect((await listTaskActivity(testDb.db, fx.ctx, task.id, {})).items.map((entry) => [entry.operation, entry.changes])).toEqual([
      ['create_task', []],
      ['move_task', []],
    ]);

    await insertActivity(task.id, '2031-02-02 10:00:00+00', { after: { title: { secretValue: 'content-confidential' } } });
    const failure = await listTaskActivity(testDb.db, fx.ctx, task.id, {}).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(failure instanceof Error ? failure.message : '').not.toContain('content-confidential');
  });

  it('[core:activity-history] a nonexistent, archived or deleted task is not_found; text that is neither an id nor a ref is invalid_locator on task', async () => {
    const archived = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Archived one' });
    const deleted = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Deleted one' });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    for (const taskId of [randomUUID(), archived.id, deleted.id]) {
      expect(await domainErrorOf(listTaskActivity(testDb.db, fx.ctx, taskId, {})), taskId).toEqual({ kind: 'not_found', resource: 'task' });
    }
    expect(await domainErrorOf(listTaskActivity(testDb.db, fx.ctx, 'not-an-id', {}))).toEqual({
      kind: 'validation',
      issues: [{ path: ['task'], code: 'invalid_locator' }],
    });
  });

  it('[core:activity-history] a cursor of another task is a validation error on cursor, and so is a limit outside 1 to 100', async () => {
    const first = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'First' });
    const second = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Second' });
    await updateTask(testDb.db, fx.ctx, { taskId: first.id, expectedRevision: 1, changes: { title: 'First b' } }, nextKey());
    const page = await listTaskActivity(testDb.db, fx.ctx, first.id, { limit: 1 });

    expect(await domainErrorOf(listTaskActivity(testDb.db, fx.ctx, second.id, { cursor: page.nextCursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(await domainErrorOf(listTaskActivity(testDb.db, fx.ctx, first.id, { limit: 0 }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['limit'], code: 'too_small' }],
    });
  });
});
