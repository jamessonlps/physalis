import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { normalizeBulkUpdateInput } from '../domain/bulk-update.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { applyBulkUpdate } from './bulk-update-tasks.ts';
import { createCore } from '../../../create-core.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the indexed batch');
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

async function newTask(title: string, target: ApiCore = core) {
  const { response } = await target.createTask(fx.ctx, { listId: fx.listId, title }, key());
  return response;
}

const one = (task: { id: string; revision: number }) => ({ taskId: task.id, expectedRevision: task.revision });

describe('[core:batch-enqueues-indexing] the batch enqueues the changed tasks', () => {
  it('[core:batch-enqueues-indexing] one job per changed task and per occurrence created; none for an unchanged or refused one', async () => {
    const changed = await newTask('Changed');
    const same = await newTask('Already urgent');
    await core.updateTask(fx.ctx, { taskId: same.id, expectedRevision: same.revision, changes: { priority: 'urgent' } }, key());
    const sameNow = await core.getTask(fx.ctx, same.id);
    const stale = await newTask('Old revision');
    const recurring = await newTask('Recurring');
    await core.setTaskRecurrence(fx.ctx, recurring.id, { recurrence: { rule: { kind: 'daily' }, from: 'closed' } }, key());
    const recurringNow = await core.getTask(fx.ctx, recurring.id);
    await clearJobs();

    const { response } = await core.bulkUpdateTasks(
      fx.ctx,
      { tasks: [one(changed), one(sameNow), { taskId: stale.id, expectedRevision: stale.revision + 5 }, one(recurringNow), { taskId: randomUUID(), expectedRevision: 1 }], changes: { priority: 'urgent' } },
      key(),
    );
    expect(response.unchanged).toEqual([same.id]);
    expect(response.skipped.map((task) => task.id)).toContain(stale.id);
    expect(await queued()).toEqual({ [changed.id]: 1, [recurring.id]: 1 });

    const again = await core.getTask(fx.ctx, recurring.id);
    await clearJobs();
    const closed = await core.bulkUpdateTasks(fx.ctx, { tasks: [one(again)], changes: { statusId: fx.statusIds.closed } }, key());
    const spawnedRef = closed.response.changed[0]?.spawnedRef ?? '';
    const spawned = await core.getTask(fx.ctx, spawnedRef);
    expect(await queued()).toEqual({ [recurring.id]: 1, [spawned.id]: 1 });
  });

  it('[core:batch-enqueues-indexing] the job enters the batch transaction: enqueued and then undone, there is no job', async () => {
    const task = await newTask('Batch undone');
    await clearJobs();
    const request = normalizeBulkUpdateInput({ tasks: [one(task)], changes: { priority: 'urgent' } });
    let insideTransaction: Record<string, number> = {};
    await expect(
      testDb.db.transaction(async (tx) => {
        const response = await applyBulkUpdate(tx, parseContext(fx.ctx), request, {
          mode: 'partial',
          traceId: null,
          sessionId: null,
          now: new Date(),
          indexing: { queue: jobs, debounceSeconds: 0 },
        });
        expect(response.changed.map((item) => item.id)).toEqual([task.id]);
        const seen = await tx.execute<{ key: string; total: number }>(
          sql.raw(`SELECT singleton_key AS key, count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = 'chunk-embed' AND state = 'created' GROUP BY singleton_key`),
        );
        insideTransaction = Object.fromEntries(seen.rows.map((row) => [row.key, row.total]));
        throw new Error('rolls back');
      }),
    ).rejects.toThrow('rolls back');
    expect(insideTransaction).toEqual({ [task.id]: 1 });
    expect(await queued()).toEqual({});
    expect((await core.getTask(fx.ctx, task.id)).priority).toBeNull();
  });

  it('[core:batch-enqueues-indexing] with an error for the whole request (a status outside the list) there is no job', async () => {
    const task = await newTask('Request refused');
    await clearJobs();
    await expect(core.bulkUpdateTasks(fx.ctx, { tasks: [one(task)], changes: { statusId: randomUUID() } }, key())).rejects.toBeInstanceOf(DomainFailure);
    expect(await queued()).toEqual({});
  });
});

describe('[core:batch-undo-enqueues-indexing] the undo enqueues only the restored ones', () => {
  it('[core:batch-undo-enqueues-indexing] the restored one goes in; the kept one (changed after the batch) does not', async () => {
    const restored = await newTask('Back');
    const kept = await newTask('Stays');
    const { response } = await core.bulkUpdateTasks(fx.ctx, { tasks: [one(restored), one(kept)], changes: { priority: 'normal' } }, key());
    const revisionOf = (id: string) => response.changed.find((task) => task.id === id)?.revision ?? 0;
    const keptNow = await core.getTask(fx.ctx, kept.id);
    await core.updateTask(fx.ctx, { taskId: kept.id, expectedRevision: keptNow.revision, changes: { title: 'Changed after' } }, key());
    await clearJobs();

    const undo = await core.undoBulkUpdateTasks(
      fx.ctx,
      { steps: [{ taskId: restored.id, revision: revisionOf(restored.id) }, { taskId: kept.id, revision: revisionOf(kept.id) }] },
      key(),
    );
    expect(undo.response.items.map((item) => [item.id, item.effect])).toEqual(expect.arrayContaining([[restored.id, 'restored'], [kept.id, 'kept']]));
    expect(await queued()).toEqual({ [restored.id]: 1 });
  });
});

describe('[core:batch-no-queue-continues] the batch and the undo do not depend on the queue', () => {
  it('[core:batch-no-queue-continues] without a queue, and with the pg-boss INSERT failing in the SAVEPOINT, the batch and the undo commit with no job', async () => {
    const failing: JobQueue = {
      enqueueInTransaction: async (tx) => {
        await tx.execute(sql`select 1 / 0`);
        return null;
      },
    };
    for (const target of [createCore(testDb.db), createCore(testDb.db, { jobQueue: failing, indexDebounceSeconds: 0 })]) {
      const task = await newTask('No queue', target);
      await clearJobs();
      const { response } = await target.bulkUpdateTasks(fx.ctx, { tasks: [one(task)], changes: { priority: 'high' } }, key());
      expect(response.changed.map((item) => item.id)).toEqual([task.id]);
      expect((await core.getTask(fx.ctx, task.id)).priority).toBe('high');
      const undo = await target.undoBulkUpdateTasks(fx.ctx, { steps: [{ taskId: task.id, revision: response.changed[0]?.revision ?? 0 }] }, key());
      expect(undo.response.items.map((item) => item.effect)).toEqual(['restored']);
      expect((await core.getTask(fx.ctx, task.id)).priority).toBeNull();
      expect(await queued()).toEqual({});
    }
  });
});
