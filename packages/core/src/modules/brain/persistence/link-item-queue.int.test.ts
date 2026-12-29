import { DocId, LINK_ITEM_QUEUE, WorkspaceId, type ChangeNotification } from '@physalis/contracts';
import { activity, links } from '@physalis/db';
import { createCoreFixture, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { createCore } from '../../../create-core.ts';
import { createJobQueue, deadLetterName, installQueueSchema, LINK_ITEM, openQueueRuntime, QUEUE_SCHEMA, QUEUES, type JobQueue, type QueueRuntime } from '../../../queue/index.ts';
import type { ChangeSignal } from '../../../shared/domain/change-feed.ts';
import { createChangeFeed, type ClosableChangeFeed } from '../../../shared/persistence/change-feed.ts';
import { createCollabStore } from '../../docs/persistence/collab-store.ts';
import { extractLinks, linkWorkspace } from './link-extraction.ts';

let testDb: TestDb;
let boss: PgBoss;
let jobs: JobQueue;
let core: ApiCore;
let fx: CoreFixture;
let bindings: JobBindings;
const running: QueueRuntime[] = [];

const key = () => `k-${randomUUID()}`;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  boss = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 3 });
  boss.on('error', () => undefined);
  await boss.start();
  jobs = createJobQueue(boss);
  core = createCore(testDb.db, { jobQueue: jobs, indexDebounceSeconds: 0, linkDebounceSeconds: 0 });
  bindings = openJobBindings(testDb.connectionString);
});

afterAll(async () => {
  await bindings.close();
  await boss.stop({ graceful: false, close: true });
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Real-time links workspace');
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name IN ('chunk-embed', 'link-item')`);
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
});

async function queued(name: string): Promise<Record<string, number>> {
  const result = await testDb.pool.query<{ key: string; total: number }>(
    `SELECT singleton_key AS key, count(*)::int AS total FROM ${QUEUE_SCHEMA}.job WHERE name = $1 AND state = 'created' GROUP BY singleton_key`,
    [name],
  );
  return Object.fromEntries(result.rows.map((row) => [row.key, row.total]));
}

async function clearJobs(): Promise<void> {
  await testDb.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.job WHERE name IN ('chunk-embed', 'link-item')`);
}

async function extractedTargets(fromItemId: string): Promise<string[]> {
  const rows = await testDb.db
    .select({ to: links.toItemId })
    .from(links)
    .where(and(eq(links.workspaceId, fx.workspaceId), eq(links.fromItemId, fromItemId), eq(links.category, 'extracted')));
  return rows.map((row) => row.to);
}

async function newDoc(title: string, contentMd = '') {
  return (await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId }, contentMd }, key())).response;
}

describe('[core:link-item-queue] the writes enqueue the extraction of the item', () => {
  it('[core:link-item-queue] the task write, the comment and the doc projection enqueue one link-item per item, in the same transaction', async () => {
    const task = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'With mention' }, key())).response;
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({ [task.id]: 1 });
    const payload = await testDb.pool.query<{ data: unknown; start_after: Date; created_on: Date }>(
      `SELECT data, start_after, created_on FROM ${QUEUE_SCHEMA}.job WHERE name = 'link-item' AND singleton_key = $1`,
      [task.id],
    );
    expect(payload.rows[0]?.data).toMatchObject({ version: 1, workspaceId: fx.workspaceId, itemId: task.id });

    await clearJobs();
    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { descriptionMd: 'Now with DOC-1' } }, key());
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({ [task.id]: 1 });
    expect(await queued('chunk-embed')).toEqual({ [task.id]: 1 });

    await clearJobs();
    await core.addComment(fx.ctx, task.id, { bodyMd: 'See the DOC-2' }, key());
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({ [task.id]: 1 });

    const doc = await newDoc('Doc');
    await clearJobs();
    const store = createCollabStore(testDb.db, () => Promise.resolve(), () => Promise.resolve(jobs), 0);
    await store.publishProjection({ workspaceId: WorkspaceId.parse(fx.workspaceId), docItemId: DocId.parse(doc.id), revision: 5, projectionMd: `Cites ${task.ref}`, blocksJson: null, serializerVersion: 1 });
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({ [doc.id]: 1 });

    await clearJobs();
    await expect(core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: 1, changes: { title: 'Old revision' } }, key())).rejects.toThrow();
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({});
  });

  it('[core:link-item-queue] without the wait option, the job waits LINK_ITEM_DEBOUNCE_SECONDS', async () => {
    const waiting = createCore(testDb.db, { jobQueue: jobs, indexDebounceSeconds: 0 });
    const task = (await waiting.createTask(fx.ctx, { listId: fx.listId, title: 'Default wait' }, key())).response;
    const result = await testDb.pool.query<{ delay: number }>(
      `SELECT extract(epoch from (start_after - created_on))::float AS delay FROM ${QUEUE_SCHEMA}.job WHERE name = 'link-item' AND singleton_key = $1`,
      [task.id],
    );
    expect(result.rows[0]?.delay).toBeGreaterThanOrEqual(1.5);
    expect(result.rows[0]?.delay).toBeLessThan(10);
  });

  it('[core:link-item-queue] a link-item that fails to enqueue never takes the write nor the chunk-embed with it', async () => {
    const onlyLinksFail: JobQueue = {
      enqueueInTransaction: async (tx, queue, payload, options) => {
        if (queue.name === LINK_ITEM.name) throw new Error('queue link-item absent');
        return jobs.enqueueInTransaction(tx, queue, payload, options);
      },
    };
    const partial = createCore(testDb.db, { jobQueue: onlyLinksFail, indexDebounceSeconds: 0, linkDebounceSeconds: 0 });

    const task = (await partial.createTask(fx.ctx, { listId: fx.listId, title: 'Saves without the new queue' }, key())).response;

    expect((await core.getTask(fx.ctx, task.id)).title).toBe('Saves without the new queue');
    expect(await queued('chunk-embed')).toEqual({ [task.id]: 1 });
    expect(await queued(LINK_ITEM_QUEUE)).toEqual({});
  });

  it('[core:link-item-queue] the handler in the runtime writes the mention in seconds (wait 0) and deletes it when the text loses it', async () => {
    const target = await newDoc('Target');
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers.filter((handler) => handler.queue === LINK_ITEM_QUEUE),
      ticks: [],
      pollingIntervalSeconds: 0.5,
    });
    running.push(runtime);
    await runtime.start();

    const task = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Source', descriptionMd: `Ver ${target.ref}` }, key())).response;
    await waitFor(async () => (await extractedTargets(task.id)).includes(target.id), { timeoutMs: 15_000, description: 'the link-item saving the mention' });

    await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { descriptionMd: 'No mention' } }, key());
    await waitFor(async () => (await extractedTargets(task.id)).length === 0, { timeoutMs: 15_000, description: 'the link-item deleting the mention' });
    expect((await core.listTaskDocs(fx.ctx, task.id, {})).items).toEqual([]);
  });

  it('[core:link-item-queue] installQueueSchema creates link-item and its dead letter in a database that already had the other queues', async () => {
    const other = await openTestDb({ template: 'template0', max: 2 });
    try {
      const without = QUEUES.filter((queue) => queue.name !== LINK_ITEM_QUEUE);
      await installQueueSchema(other.connectionString, without);
      const names = async () => (await other.pool.query<{ name: string }>(`SELECT name FROM ${QUEUE_SCHEMA}.queue WHERE name LIKE 'link-item%' ORDER BY name`)).rows.map((row) => row.name);
      expect(await names()).toEqual([]);

      await installQueueSchema(other.connectionString, QUEUES);

      expect(await names()).toEqual([LINK_ITEM_QUEUE, deadLetterName(LINK_ITEM_QUEUE)]);
      const policy = await other.pool.query<{ policy: string; dead_letter: string | null }>(`SELECT policy, dead_letter FROM ${QUEUE_SCHEMA}.queue WHERE name = $1`, [LINK_ITEM_QUEUE]);
      expect(policy.rows[0]).toEqual({ policy: 'short', dead_letter: deadLetterName(LINK_ITEM_QUEUE) });
    } finally {
      await other.dispose();
    }
  });
});

describe('[core:links-change-notify] the extraction notifies links on the real-time channel', () => {
  let feed: ClosableChangeFeed;
  let received: ChangeNotification[];
  let unsubscribe: () => void;

  beforeEach(async () => {
    received = [];
    feed = createChangeFeed({ connectionString: testDb.connectionString });
    unsubscribe = await feed.subscribe((signal: ChangeSignal) => {
      if (signal.type === 'change') received.push(signal.change);
    });
  });

  afterEach(async () => {
    unsubscribe();
    await feed.close();
  });

  async function settle(): Promise<void> {
    const probe = (await createCore(testDb.db).createTask(fx.ctx, { listId: fx.listId, title: 'Probe' }, key())).response;
    const [row] = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, probe.id)));
    await waitFor(() => received.some((change) => change.kind === 'activity' && change.id === row?.id), { timeoutMs: 15_000, description: 'the probe arriving' });
  }

  const linksNotices = () => received.filter((change) => change.kind === 'links' && change.ws === fx.workspaceId).map((change) => change.id);

  it('[core:links-change-notify] the extraction of one item that inserts or deletes notifies the item; the one that changes nothing does not', async () => {
    const plain = createCore(testDb.db);
    const target = await newDoc('Target of the warning');
    const task = (await plain.createTask(fx.ctx, { listId: fx.listId, title: 'Source of the warning', descriptionMd: `Cites ${target.ref}` }, key())).response;

    expect(await extractLinks(testDb.db, fx.workspaceId, task.id)).toBe('published');
    await settle();
    expect(linksNotices()).toEqual([task.id]);
    expect(received.find((change) => change.kind === 'links')).toEqual({ v: 1, ws: fx.workspaceId, kind: 'links', id: task.id });

    expect(await extractLinks(testDb.db, fx.workspaceId, task.id)).toBe('unchanged');
    await settle();
    expect(linksNotices()).toEqual([task.id]);

    await plain.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { descriptionMd: 'With nothing' } }, key());
    expect(await extractLinks(testDb.db, fx.workspaceId, task.id)).toBe('published');
    await settle();
    expect(linksNotices()).toEqual([task.id, task.id]);
  });

  it('[core:links-change-notify] the sweep that publishes notifies each item that changed, and a sweep with nothing late notifies nothing', async () => {
    const plain = createCore(testDb.db);
    const target = await newDoc('Target of the sweep');
    const citing = (await plain.createTask(fx.ctx, { listId: fx.listId, title: 'Cites', descriptionMd: `Ver ${target.ref}` }, key())).response;
    const silent = (await plain.createTask(fx.ctx, { listId: fx.listId, title: 'No cites' }, key())).response;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

    await linkWorkspace(testDb.db, fx.workspaceId, { log });
    await settle();
    expect(linksNotices()).toEqual([citing.id]);
    expect(linksNotices()).not.toContain(silent.id);
    expect(linksNotices()).not.toContain(target.id);

    await linkWorkspace(testDb.db, fx.workspaceId, { log });
    await settle();
    expect(linksNotices()).toEqual([citing.id]);
  });
});
