import { createCoreFixture, createTaskViaCore, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createCore } from '../../../create-core.ts';
import { openJobBindings, TRASH_PURGE_EVERY_SECONDS, type JobBindings } from '../../../composition/job-bindings.ts';
import { deadLetterName, QUEUE_SCHEMA } from '../../../queue/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import { QUEUES, TRASH_PURGE } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';

let testDb: TestDb;
let bindings: JobBindings;
let fx: CoreFixture;
const running: QueueRuntime[] = [];

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  bindings = openJobBindings(testDb.connectionString);
});

afterAll(async () => {
  await bindings.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Worker purge workspace');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
});

const silent: JobLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const onlyPurge = (entry: { readonly queue: string }) => entry.queue === TRASH_PURGE.name;

const present = async (id: string) => ((await testDb.pool.query('SELECT 1 FROM items WHERE id = $1', [id])).rowCount ?? 0) > 0;

async function oldVersions(docId: string): Promise<void> {
  for (const seq of [1, 2, 3, 4]) {
    await testDb.pool.query(
      `INSERT INTO doc_versions (workspace_id, doc_item_id, seq, via, projection_md, blocks_json, block_digest, content_hash, summary, schema_version, serializer_version, item_revision, created_at, updated_at)
       VALUES ($1, $2, $3, $4, '', '[]'::jsonb, '[]'::jsonb, $5, '{"added":0,"removed":0,"changed":0}'::jsonb, 2, 2, 1,
         date_trunc('day', now(), 'UTC') - make_interval(days => $6::int) + make_interval(hours => $7::int),
         date_trunc('day', now(), 'UTC') - make_interval(days => $6::int) + make_interval(hours => $7::int))`,
      [fx.workspaceId, docId, seq, seq === 1 ? 'baseline' : 'editor', String(seq).repeat(64).slice(0, 64), seq === 1 ? 41 : 40, 8 + seq],
    );
  }
}

describe('[core:trash-job-in-runtime] the trash-purge job through the real runtime', () => {
  it('[core:trash-job-in-runtime] the queue is in the registry, exclusive, installed with the dead letter, and the tick is daily', async () => {
    expect(QUEUES.map((queue) => queue.name)).toContain('trash-purge');
    expect(TRASH_PURGE.options?.policy).toBe('exclusive');
    expect(bindings.handlers.map((handler) => handler.queue)).toContain('trash-purge');
    expect(bindings.ticks.find((tick) => tick.queue === 'trash-purge')?.everySeconds).toBe(TRASH_PURGE_EVERY_SECONDS);
    expect(TRASH_PURGE_EVERY_SECONDS).toBe(86_400);
    const installed = await testDb.pool.query<{ name: string }>(`SELECT name FROM pgboss.queue WHERE name = ANY($1) ORDER BY name`, [['trash-purge', deadLetterName('trash-purge')]]);
    expect(installed.rows.map((row) => row.name)).toEqual(['trash-purge', 'trash-purge.dead']);
  });

  it('[core:trash-job-in-runtime] on startup, the tick enqueues the workspace with an expired task and the handler purges it; the 29-day task stays', async () => {
    const core = createCore(testDb.db);
    const make = async (title: string, days: number) => {
      const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title });
      await core.deleteTask(fx.ctx, task.id, { expectedRevision: 1 }, `purge-${task.id}`);
      await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = $2`, [String(days), task.id]);
      return task;
    };
    const expired = await make('Expired', 31);
    const recent = await make('Recent', 29);

    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers.filter(onlyPurge),
      ticks: bindings.ticks.filter(onlyPurge),
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    running.push(runtime);
    await runtime.start();
    await waitFor(async () => !(await present(expired.id)), { timeoutMs: 20_000, description: 'the handler deletes the task that expired' });

    expect(await present(recent.id)).toBe(true);
  }, 60_000);

  it('[core:trash-job-in-runtime] the same job purges the expired doc of a workspace that has no expired task; the 29-day doc stays', async () => {
    const core = createCore(testDb.db);
    const make = async (title: string, days: number) => {
      const doc = (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId } }, `doc-${randomUUID()}`)).response;
      await core.deleteDoc(fx.ctx, doc.id, `purge-${doc.id}`);
      await testDb.pool.query(`UPDATE items SET deleted_at = now() - ($1 || ' days')::interval WHERE id = $2`, [String(days), doc.id]);
      return doc;
    };
    const expired = await make('Expired doc', 31);
    const recent = await make('Recent doc', 29);

    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers.filter(onlyPurge),
      ticks: bindings.ticks.filter(onlyPurge),
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    running.push(runtime);
    await runtime.start();
    await waitFor(async () => !(await present(expired.id)), { timeoutMs: 20_000, description: 'the handler deletes the expired doc' });

    expect(await present(recent.id)).toBe(true);
  }, 60_000);

  it('[core:doc-version-prune] the same job prunes the old editor versions of a workspace with nothing in the trash', async () => {
    const core = createCore(testDb.db);
    const doc = (await core.createDoc(fx.ctx, { title: 'Doc with versions', location: { kind: 'space', id: fx.spaceId } }, `doc-${randomUUID()}`)).response;
    await oldVersions(doc.id);
    const count = async () => (await testDb.pool.query<{ total: number }>('SELECT count(*)::int AS total FROM doc_versions WHERE doc_item_id = $1', [doc.id])).rows[0]?.total;

    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers.filter(onlyPurge),
      ticks: bindings.ticks.filter(onlyPurge),
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    running.push(runtime);
    await runtime.start();
    await waitFor(async () => (await count()) === 2, { timeoutMs: 20_000, description: 'the handler prunes the old editor versions 2 and 3' });
    expect(await present(doc.id)).toBe(true);
  }, 60_000);

  it('[core:doc-version-prune] a prune that throws does not undo the purge the same job already made: the job fails and the expired doc stays gone', async () => {
    const core = createCore(testDb.db);
    const pruned = (await core.createDoc(fx.ctx, { title: 'Doc with versions', location: { kind: 'space', id: fx.spaceId } }, `doc-${randomUUID()}`)).response;
    await oldVersions(pruned.id);
    const expired = (await core.createDoc(fx.ctx, { title: 'Expired doc', location: { kind: 'space', id: fx.spaceId } }, `doc-${randomUUID()}`)).response;
    await core.deleteDoc(fx.ctx, expired.id, `purge-${expired.id}`);
    await testDb.pool.query(`UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = $1`, [expired.id]);
    const trigger = `prune_fails_${randomUUID().replaceAll('-', '')}`;
    const docId = z.uuid().parse(pruned.id);
    await testDb.pool.query(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'prune refused'; END $$`);
    await testDb.pool.query(`CREATE TRIGGER ${trigger} BEFORE DELETE ON doc_versions FOR EACH ROW WHEN (OLD.doc_item_id = '${docId}'::uuid) EXECUTE FUNCTION ${trigger}()`);
    try {
      const runtime = openQueueRuntime(testDb.connectionString, {
        queues: QUEUES,
        handlers: bindings.handlers.filter(onlyPurge),
        ticks: bindings.ticks.filter(onlyPurge),
        pollingIntervalSeconds: 0.5,
        log: silent,
      });
      running.push(runtime);
      await runtime.start();
      await waitFor(async () => !(await present(expired.id)), { timeoutMs: 20_000, description: 'the handler purges the expired doc' });
      const failedJobs = async () =>
        (
          await testDb.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = $1 AND data ->> 'workspaceId' = $2 AND state IN ('retry', 'failed')`, [
            TRASH_PURGE.name,
            fx.workspaceId,
          ])
        ).rows[0]?.total ?? 0;
      await waitFor(async () => (await failedJobs()) > 0, { timeoutMs: 20_000, description: 'the prune fails the job' });
      const versions = await testDb.pool.query<{ total: number }>('SELECT count(*)::int AS total FROM doc_versions WHERE doc_item_id = $1', [pruned.id]);
      expect(versions.rows[0]?.total).toBe(4);
      expect(await present(expired.id)).toBe(false);
    } finally {
      while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
      await testDb.pool.query(`DROP TRIGGER ${trigger} ON doc_versions`);
      await testDb.pool.query(`DROP FUNCTION ${trigger}()`);
    }
  }, 60_000);
});
