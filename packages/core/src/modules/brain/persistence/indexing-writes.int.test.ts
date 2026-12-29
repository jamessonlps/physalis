import { DocId, WorkspaceId } from '@physalis/contracts';
import { createCoreFixture, createList, endSession, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCollabStore, openCollabStore } from '../../docs/persistence/collab-store.ts';
import { createCore } from '../../../create-core.ts';
import { enqueueIndexing } from '../../../shared/persistence/index.ts';
import { createJobQueue, type JobQueue } from '../../../queue/index.ts';
import { QUEUE_SCHEMA } from '../../../queue/index.ts';

let testDb: TestDb;
let boss: PgBoss;
let jobs: JobQueue;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  jobs = createJobQueue(boss);
  core = createCore(testDb.db, { jobQueue: jobs, indexDebounceSeconds: 0 });
});

afterAll(async () => {
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Indexed writes workspace');
  await clearJobs();
});

const key = () => `k-${randomUUID()}`;

async function clearJobs() {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed'`);
}

async function queued(): Promise<Record<string, number>> {
  const result = await testDb.pool.query<{ key: string; total: number }>(
    `SELECT singleton_key AS key, count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' GROUP BY singleton_key`,
  );
  return Object.fromEntries(result.rows.map((row) => [row.key, row.total]));
}

async function payloadOf(itemId: string): Promise<unknown> {
  const result = await testDb.pool.query<{ data: unknown }>(`SELECT data FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND singleton_key = $1`, [itemId]);
  return result.rows[0]?.data;
}

async function newTask(title = 'Task indexed', target: ApiCore = core) {
  const { response } = await target.createTask(fx.ctx, { listId: fx.listId, title }, key());
  return response;
}

async function expectQueued(write: () => Promise<unknown>, itemIds: readonly string[]) {
  await clearJobs();
  await write();
  expect(await queued()).toEqual(Object.fromEntries(itemIds.map((id) => [id, 1])));
}

describe('[core:write-enqueues-indexing] writes enqueue the indexing', () => {
  it('[core:write-enqueues-indexing] creating, editing and reordering a task enqueue the item, with the versioned payload', async () => {
    const task = await newTask();
    expect(await queued()).toEqual({ [task.id]: 1 });
    expect(await payloadOf(task.id)).toMatchObject({ version: 1, workspaceId: fx.workspaceId, itemId: task.id });

    let revision = task.revision;
    await expectQueued(async () => {
      revision = (await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: revision, changes: { title: 'Edited' } }, key())).response.revision;
    }, [task.id]);
    await expectQueued(async () => {
      await core.reorderTask(fx.ctx, { taskId: task.id, expectedRevision: revision, statusId: fx.statusIds.active, beforeTaskId: null, afterTaskId: null }, key());
    }, [task.id]);
  });

  it('[core:write-enqueues-indexing] closing a recurring task enqueues the task and the new occurrence', async () => {
    const task = await newTask('Recurring');
    await core.setTaskRecurrence(fx.ctx, task.id, { recurrence: { rule: { kind: 'daily' }, from: 'closed' } }, key());
    const current = await core.getTask(fx.ctx, task.id);
    await clearJobs();
    const { response } = await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: current.revision, changes: { statusId: fx.statusIds.closed } }, key());
    const spawned = await core.getTask(fx.ctx, response.spawnedRef ?? '');
    expect(await queued()).toEqual({ [task.id]: 1, [spawned.id]: 1 });

    const other = await newTask('Recurring by the board');
    await core.setTaskRecurrence(fx.ctx, other.id, { recurrence: { rule: { kind: 'daily' }, from: 'closed' } }, key());
    const before = await core.getTask(fx.ctx, other.id);
    await clearJobs();
    const reordered = await core.reorderTask(fx.ctx, { taskId: other.id, expectedRevision: before.revision, statusId: fx.statusIds.closed, beforeTaskId: null, afterTaskId: null }, key());
    const next = await core.getTask(fx.ctx, reordered.response.spawnedRef ?? '');
    expect(await queued()).toEqual({ [other.id]: 1, [next.id]: 1 });
  });

  it('[core:write-enqueues-indexing] moving, undoing a move, reparenting and restoring enqueue the tasks; archiving does not', async () => {
    const parent = await newTask('Parent');
    const child = await newTask('Child');
    const { list: other } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });

    let moved: { taskId: string; revision: number }[] = [];
    await expectQueued(async () => {
      const { response } = await core.moveTasks(fx.ctx, { tasks: [{ taskId: child.id, expectedRevision: child.revision }], toListId: other.id }, key());
      moved = response.moved.map((task) => ({ taskId: task.id, revision: task.revision }));
    }, [child.id]);
    await expectQueued(() => core.undoMoveTasks(fx.ctx, { moves: moved }, key()), [child.id]);

    const back = await core.getTask(fx.ctx, child.id);
    await expectQueued(() => core.setTaskParent(fx.ctx, { taskId: child.id, expectedRevision: back.revision, parentTaskId: parent.id }, key()), [child.id]);

    const current = await core.getTask(fx.ctx, parent.id);
    await expectQueued(() => core.archiveTasks(fx.ctx, { tasks: [{ taskId: parent.id, expectedRevision: current.revision }] }, key()), []);
    await expectQueued(() => core.restoreTasks(fx.ctx, { taskIds: [parent.id] }, key()), [parent.id, child.id]);
  });

  it('[core:write-enqueues-indexing] the four comment writes enqueue the task', async () => {
    const task = await newTask();
    let commentId = '';
    await expectQueued(async () => {
      commentId = (await core.addComment(fx.ctx, task.id, { bodyMd: 'First' }, key())).response.id;
    }, [task.id]);
    await expectQueued(() => core.editComment(fx.ctx, task.id, commentId, { bodyMd: 'Edited' }, key()), [task.id]);
    await expectQueued(() => core.deleteComment(fx.ctx, task.id, commentId, key()), [task.id]);

    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await expectQueued(() => core.addAgentComment(grant.ctx, task.id, { bodyMd: 'Of the agent' }, key()), [task.id]);
  });

  it('[core:write-enqueues-indexing] creating a doc (by the person and by the agent), renaming it and publishing the projection enqueue the doc', async () => {
    let docId = '';
    await clearJobs();
    docId = (await core.createDoc(fx.ctx, { title: 'Doc', location: { kind: 'space', id: fx.spaceId }, contentMd: 'Text' }, key())).response.id;
    expect(await queued()).toEqual({ [docId]: 1 });
    await expectQueued(() => core.renameDoc(fx.ctx, docId, { title: 'Doc renamed' }, key()), [docId]);

    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await clearJobs();
    const agentDoc = (await core.createAgentDoc(grant.ctx, { title: "The agent's doc", location: { kind: 'space', id: fx.spaceId } }, key())).response.id;
    expect(await queued()).toEqual({ [agentDoc]: 1 });

    const store = createCollabStore(testDb.db, () => Promise.resolve(), () => Promise.resolve(jobs), 0);
    const doc = { workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(docId) };
    await expectQueued(() => store.publishProjection({ ...doc, revision: 5, projectionMd: 'New projection', blocksJson: null, serializerVersion: 1 }), [docId]);
    await expectQueued(() => store.publishProjection({ ...doc, revision: 4, projectionMd: 'Old', blocksJson: null, serializerVersion: 1 }), []);

    const bare = createCollabStore(testDb.db);
    await expectQueued(() => bare.publishProjection({ ...doc, revision: 7, projectionMd: 'No queue', blocksJson: null, serializerVersion: 1 }), []);
    await bare.close();

    const opened = openCollabStore(testDb.connectionString);
    await expectQueued(() => opened.publishProjection({ ...doc, revision: 8, projectionMd: 'By the collab', blocksJson: null, serializerVersion: 1 }), [docId]);
    await opened.close();
  });

  it('[core:write-enqueues-indexing] the session undo enqueues the compensated tasks and the ones of the deleted comments', async () => {
    const existing = await newTask('Existing');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    await core.updateTask(grant.ctx, { taskId: existing.id, expectedRevision: existing.revision, changes: { title: 'Of the agent' } }, key());
    const commented = await newTask('Commented');
    await core.addAgentComment(grant.ctx, commented.id, { bodyMd: 'Of the agent' }, key());
    await endSession(core, fx.ctx, grant.sessionId);
    await expectQueued(() => core.undoAgentSession(fx.ctx, grant.sessionId, key()), [existing.id, commented.id]);
  });

  it('[core:write-enqueues-indexing] the job goes into the write\'s transaction: if undone, there is no job; a burst coalesces into one job', async () => {
    const task = await newTask();
    await clearJobs();
    await expect(
      testDb.db.transaction(async (tx) => {
        await enqueueIndexing(tx, { queue: jobs, debounceSeconds: 0 }, WorkspaceId.parse(fx.workspaceId), [task.id]);
        throw new Error('rolls back');
      }),
    ).rejects.toThrow('rolls back');
    expect(await queued()).toEqual({});

    const debounced = createCore(testDb.db, { jobQueue: jobs });
    let revision = task.revision;
    for (const title of ['One', 'Two', 'Three']) {
      revision = (await debounced.updateTask(fx.ctx, { taskId: task.id, expectedRevision: revision, changes: { title } }, key())).response.revision;
    }
    expect(await queued()).toEqual({ [task.id]: 1 });
    const result = await testDb.pool.query<{ delayed: boolean }>(
      `SELECT start_after > now() + interval '2 seconds' AS delayed FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND singleton_key = $1`,
      [task.id],
    );
    expect(result.rows.map((row) => row.delayed)).toEqual([true]);
  });
});

describe('[core:write-no-queue-continues] the write does not depend on the queue', () => {
  it('[core:write-no-queue-continues] with no queue in createCore, or with a queue that does not open, the write commits with no job', async () => {
    const task = await newTask('No queue', createCore(testDb.db));
    expect((await core.getTask(fx.ctx, task.id)).title).toBe('No queue');
    const unopened = createCore(testDb.db, { jobQueue: () => Promise.reject(new Error('queue down')) });
    const other = await newTask('Queue down', unopened);
    expect((await core.getTask(fx.ctx, other.id)).title).toBe('Queue down');
    expect(await queued()).toEqual({});
  });

  it('[core:write-no-queue-continues] with the enqueue failing inside the transaction, only the savepoint is undone and the write commits', async () => {
    const failing: JobQueue = {
      enqueueInTransaction: async (tx) => {
        await tx.execute(sql`select 1 / 0`);
        return null;
      },
    };
    const broken = createCore(testDb.db, { jobQueue: failing, indexDebounceSeconds: 0 });
    const task = await newTask('Queue broken', broken);
    const { response } = await broken.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { title: 'Still saves' } }, key());
    expect(response.revision).toBe(task.revision + 1);
    expect((await core.getTask(fx.ctx, task.id)).title).toBe('Still saves');
    expect(await queued()).toEqual({});
  });
});
