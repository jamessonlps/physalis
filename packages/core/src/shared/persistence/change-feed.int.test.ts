import { EVENTS_CHANNEL, type ChangeNotification } from '@physalis/contracts';
import { activity, mutationPlans, notifications } from '@physalis/db';
import {
  createCoreFixture,
  createTaskViaCore,
  grantAgentSession,
  openTestDb,
  waitFor,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChangeSignal } from '../domain/change-feed.ts';
import type { ApiCore } from '../../api-core.ts';
import { CHANGE_FEED_APPLICATION_NAME, createChangeFeed, type ClosableChangeFeed } from './change-feed.ts';
import { createCore, openCore } from '../../create-core.ts';
import { dispatchDueReminders } from '../../modules/reminders/index.ts';
import { PersistenceError } from './transaction.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

const NOW = new Date('2026-11-19T15:00:00.000Z');
const MINUTE = 60_000;
const key = () => randomUUID();
const TIMEOUT = 15_000;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE TABLE test_feed_failure (workspace_id uuid PRIMARY KEY);
    CREATE FUNCTION test_feed_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM test_feed_failure WHERE workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'failure induced after the activity' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_feed_fail_keys BEFORE UPDATE ON idempotency_keys FOR EACH ROW EXECUTE FUNCTION test_feed_fail();
  `);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Real-time workspace');
});

const feeds: ClosableChangeFeed[] = [];

afterEach(async () => {
  await Promise.all(feeds.splice(0).map((feed) => feed.close()));
});

function newFeed(options: Parameters<typeof createChangeFeed>[1] = {}): ClosableChangeFeed {
  const feed = createChangeFeed(testDb.db.$client.options, options);
  feeds.push(feed);
  return feed;
}

function collector() {
  const signals: ChangeSignal[] = [];
  return {
    signals,
    listener: (signal: ChangeSignal): void => {
      signals.push(signal);
    },
    changes: (): ChangeNotification[] => signals.flatMap((signal) => (signal.type === 'change' ? [signal.change] : [])),
    resyncs: (): number => signals.filter((signal) => signal.type === 'resync').length,
  };
}

async function insertActivityRow(workspaceId: string = fx.workspaceId): Promise<string> {
  const [row] = await testDb.db
    .insert(activity)
    .values({ workspaceId, actorId: fx.actorId, operation: 'probe_test' })
    .returning({ id: activity.id });
  if (row === undefined) throw new Error('INSERT without a row');
  return row.id;
}

async function feedConnections(): Promise<number[]> {
  const result = await testDb.pool.query<{ pid: number }>(
    'SELECT pid FROM pg_stat_activity WHERE application_name = $1 AND datname = current_database()',
    [CHANGE_FEED_APPLICATION_NAME],
  );
  return result.rows.map((row) => row.pid);
}

async function terminateFeedConnections(): Promise<void> {
  for (const pid of await feedConnections()) await testDb.pool.query('SELECT pg_terminate_backend($1)', [pid]);
}

const connectionCount = async (): Promise<number> => (await feedConnections()).length;

describe('[core:listener-real-events] real core writes reach the subscribe', () => {
  it('[core:listener-real-events] creating and editing a task, commenting, proposing and approving a plan and firing a reminder arrive with the kind and the id of the row', async () => {
    const received = collector();
    const unsubscribe = await core.changes.subscribe(received.listener);
    try {
      const created = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task live', dueDate: '2026-11-20' }, key(), NOW)).response;
      const current = await core.getTask(fx.ctx, created.id);
      await core.updateTask(fx.ctx, { taskId: created.id, expectedRevision: current.revision, changes: { title: 'Task live 2' } }, key(), NOW);
      await core.addComment(fx.ctx, created.id, { bodyMd: 'A comment' }, key());
      const other = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'To archive' });
      const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, now: NOW });
      const plan = (await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive the leftover', taskIds: [other.id] }, key(), NOW)).response;
      await core.approvePlan(fx.ctx, plan.id, key(), new Date(NOW.getTime() + MINUTE));
      await core.createReminder(fx.ctx, created.id, { kind: 'at', at: new Date(NOW.getTime() + MINUTE).toISOString() }, key(), NOW);
      await dispatchDueReminders(testDb.db, fx.workspaceId, new Date(NOW.getTime() + 2 * MINUTE), { lastAttempt: false });

      const marker = await insertActivityRow();
      await waitFor(() => received.changes().some((change) => change.id === marker), { timeoutMs: TIMEOUT, description: 'the final probe' });

      const rows = {
        activity: (await testDb.db.select({ id: activity.id }).from(activity).where(eq(activity.workspaceId, fx.workspaceId))).map((row) => row.id),
        plan: (await testDb.db.select({ id: mutationPlans.id }).from(mutationPlans).where(eq(mutationPlans.workspaceId, fx.workspaceId))).map((row) => row.id),
        notification: await testDb.db
          .select({ id: notifications.id, to: notifications.recipientActorId })
          .from(notifications)
          .where(eq(notifications.workspaceId, fx.workspaceId)),
      };
      expect(rows.activity.length).toBeGreaterThanOrEqual(6);
      expect(rows.plan).toEqual([plan.id]);
      expect(rows.notification).toHaveLength(1);

      const mine = received.changes().filter((change) => change.ws === fx.workspaceId);
      const idsOf = (kind: ChangeNotification['kind']) => new Set(mine.filter((change) => change.kind === kind).map((change) => change.id));
      expect(idsOf('activity')).toEqual(new Set(rows.activity));
      expect(idsOf('plan')).toEqual(new Set(rows.plan));
      expect(idsOf('notification')).toEqual(new Set(rows.notification.map((row) => row.id)));
      expect(mine.filter((change) => change.kind === 'plan').length).toBeGreaterThanOrEqual(2);
      expect(mine.filter((change) => change.kind === 'notification')).toEqual([
        { v: 1, ws: fx.workspaceId, kind: 'notification', id: rows.notification[0]?.id, to: rows.notification[0]?.to },
      ]);
      expect(mine.filter((change) => change.kind !== 'notification').every((change) => !('to' in change))).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it('[core:listener-real-events] a write that fails after the activity and is undone does not arrive', async () => {
    const received = collector();
    const unsubscribe = await core.changes.subscribe(received.listener);
    try {
      await testDb.pool.query('INSERT INTO test_feed_failure (workspace_id) VALUES ($1)', [fx.workspaceId]);
      await expect(core.createTask(fx.ctx, { listId: fx.listId, title: 'Will undo' }, key(), NOW)).rejects.toBeInstanceOf(PersistenceError);
      await testDb.pool.query('DELETE FROM test_feed_failure WHERE workspace_id = $1', [fx.workspaceId]);

      const kept = (await core.createTask(fx.ctx, { listId: fx.listId, title: 'Stays' }, key(), NOW)).response;
      const marker = await insertActivityRow();
      await waitFor(() => received.changes().some((change) => change.id === marker), { timeoutMs: TIMEOUT, description: 'the final probe' });

      const rows = await testDb.db.select({ id: activity.id, itemId: activity.itemId }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
      expect(rows.map((row) => row.itemId)).toContain(kept.id);
      const mine = received.changes().filter((change) => change.ws === fx.workspaceId);
      expect(new Set(mine.map((change) => change.id))).toEqual(new Set(rows.map((row) => row.id)));
    } finally {
      unsubscribe();
    }
  });
});

describe('[core:listener-one-connection] one connection per process, not per subscriber', () => {
  it('[core:listener-one-connection] without a subscriber there is no connection; several share one; the last one to leave closes it and a new one reopens it', async () => {
    const feed = newFeed();
    expect(await connectionCount()).toBe(0);

    const first = collector();
    const second = collector();
    const third = collector();
    const offFirst = await feed.subscribe(first.listener);
    const offSecond = await feed.subscribe(second.listener);
    const offThird = await feed.subscribe(third.listener);
    expect(await connectionCount()).toBe(1);

    offFirst();
    offFirst();
    offSecond();
    expect(await connectionCount()).toBe(1);
    const stillThere = await insertActivityRow();
    await waitFor(() => third.changes().some((change) => change.id === stillThere), { timeoutMs: TIMEOUT, description: 'the subscriber that remained' });
    expect(first.changes().some((change) => change.id === stillThere)).toBe(false);

    offThird();
    await waitFor(async () => (await connectionCount()) === 0, { timeoutMs: TIMEOUT, description: 'the connection closes' });

    const again = collector();
    const offAgain = await feed.subscribe(again.listener);
    expect(await connectionCount()).toBe(1);
    const reopened = await insertActivityRow();
    await waitFor(() => again.changes().some((change) => change.id === reopened), { timeoutMs: TIMEOUT, description: 'the notice on the new connection' });
    offAgain();
  });

  it('[core:listener-one-connection] two subscribes at the same time open a single connection', async () => {
    const feed = newFeed();
    const [offA, offB] = await Promise.all([feed.subscribe(collector().listener), feed.subscribe(collector().listener)]);
    expect(await connectionCount()).toBe(1);
    offA();
    offB();
  });

  it('[core:listener-one-connection] a subscriber that throws does not stop the others from receiving', async () => {
    const warnings: string[] = [];
    const feed = newFeed({ log: { warn: (_fields, message) => warnings.push(message) } });
    const healthy = collector();
    const offBroken = await feed.subscribe(() => {
      throw new Error('secret-of-the-subscriber');
    });
    const offHealthy = await feed.subscribe(healthy.listener);
    const id = await insertActivityRow();
    await waitFor(() => healthy.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the healthy subscriber' });
    expect(warnings).toContain('change listener subscriber failed');
    offBroken();
    offHealthy();
  });

  it('[core:listener-one-connection] closing the feed drops the connection and refuses new subscribers; closing in the middle of the connection leaves nothing open', async () => {
    const feed = newFeed();
    const racing = feed.subscribe(collector().listener);
    const closing = feed.close();
    await expect(racing).rejects.toBeInstanceOf(PersistenceError);
    await closing;
    await waitFor(async () => (await connectionCount()) === 0, { timeoutMs: TIMEOUT, description: 'the connection closes' });
    await expect(feed.subscribe(collector().listener)).rejects.toBeInstanceOf(PersistenceError);
    expect(await connectionCount()).toBe(0);
  });
});

describe('[core:listener-one-connection] the core opened with its own connection', () => {
  it('[core:listener-one-connection] openCore listens on a single connection and close() drops it along with the pool', async () => {
    const opened = openCore(testDb.connectionString, { max: 2 });
    expect(await connectionCount()).toBe(0);
    const received = collector();
    const off = await opened.core.changes.subscribe(received.listener);
    await opened.core.changes.subscribe(collector().listener);
    expect(await connectionCount()).toBe(1);
    const id = await insertActivityRow();
    await waitFor(() => received.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the notice through the open core' });

    await opened.close();
    await opened.close();
    await waitFor(async () => (await connectionCount()) === 0, { timeoutMs: TIMEOUT, description: 'the connection closes with the core' });
    off();
    await expect(opened.core.changes.subscribe(collector().listener)).rejects.toBeInstanceOf(PersistenceError);
  });
});

describe('[core:listener-one-connection] the listener telemetry', () => {
  it('[core:listener-one-connection] one change_feed.connect span per connection attempt, with no content and no span per event', async () => {
    const feed = newFeed({ reconnectDelay: () => 5 });
    const received = collector();
    exporter.reset();
    const off = await feed.subscribe(received.listener);
    for (let index = 0; index < 3; index += 1) await insertActivityRow();
    await waitFor(() => received.changes().length === 3, { timeoutMs: TIMEOUT, description: 'the three notices' });
    const connects = () => exporter.getFinishedSpans().filter((span) => span.name === 'change_feed.connect');

    expect(connects()).toHaveLength(1);
    expect(connects()[0]?.attributes).toEqual({ workspace_id: 'none', session_id: 'none', feature: 'events' });
    expect(connects()[0]?.parentSpanContext).toBeUndefined();
    expect(exporter.getFinishedSpans().filter((span) => span.name.startsWith('change_feed.'))).toHaveLength(1);

    await terminateFeedConnections();
    await waitFor(() => received.resyncs() === 1, { timeoutMs: TIMEOUT, description: 'the listener comes back' });
    expect(connects()).toHaveLength(2);
    off();
  });
});

describe('[core:listener-reconnects] the listener comes back by itself after dropping', () => {
  it('[core:listener-reconnects] with the connection dropped, all subscribers receive resync, the listener comes back and a new event arrives', async () => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    const feed = newFeed({ reconnectDelay: () => 5, log: { warn: (fields, message) => lines.push({ fields, message }) } });
    const a = collector();
    const b = collector();
    const offA = await feed.subscribe(a.listener);
    const offB = await feed.subscribe(b.listener);
    const [pid] = await feedConnections();

    await terminateFeedConnections();
    await waitFor(() => a.resyncs() === 1 && b.resyncs() === 1, { timeoutMs: TIMEOUT, description: 'the resync of the two' });
    const [newPid] = await feedConnections();
    expect(newPid).toBeDefined();
    expect(newPid).not.toBe(pid);

    const id = await insertActivityRow();
    await waitFor(() => a.changes().some((change) => change.id === id) && b.changes().some((change) => change.id === id), {
      timeoutMs: TIMEOUT,
      description: 'the event after the return',
    });
    expect(lines.map((line) => line.message)).toContain('change listener dropped');
    offA();
    offB();
  });

  it('[core:listener-reconnects] with the database down, the listener tries again without dropping anyone and, when it is back, sends resync', async () => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    let databaseUp = true;
    const feed = newFeed({
      reconnectDelay: () => 5,
      log: { warn: (fields, message) => lines.push({ fields, message }) },
      createClient: (config) => new Client(databaseUp ? config : { ...config, connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none' }),
    });
    const a = collector();
    const off = await feed.subscribe(a.listener);

    databaseUp = false;
    await terminateFeedConnections();
    await waitFor(() => lines.filter((line) => line.message === 'change listener did not reconnect').length >= 2, {
      timeoutMs: TIMEOUT,
      description: 'two attempts that fail',
    });
    const attempts = lines.filter((line) => line.message === 'change listener did not reconnect').map((line) => line.fields['attempt']);
    expect(attempts.slice(0, 2)).toEqual([1, 2]);
    expect(a.resyncs()).toBe(0);

    databaseUp = true;
    await waitFor(() => a.resyncs() === 1, { timeoutMs: TIMEOUT, description: 'the resync of the return' });
    const id = await insertActivityRow();
    await waitFor(() => a.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the event after the return' });
    off();
  });

  it('[core:listener-reconnects] the last subscriber to leave while the listener reconnects does not leave the connection open', async () => {
    let creations = 0;
    let leave = (): void => {};
    let reopenedAndClosed: Promise<void> | undefined;
    const feed = newFeed({
      reconnectDelay: () => 5,
      createClient: (config) => {
        creations += 1;
        const created = new Client(config);
        if (creations === 2) {
          reopenedAndClosed = new Promise<void>((resolve) => {
            created.once('end', resolve);
          });
          leave();
        }
        return created;
      },
    });
    leave = await feed.subscribe(collector().listener);

    await terminateFeedConnections();
    await waitFor(() => reopenedAndClosed !== undefined, { timeoutMs: TIMEOUT, description: 'the reconnection starts' });
    await reopenedAndClosed;
    await waitFor(async () => (await connectionCount()) === 0, { timeoutMs: TIMEOUT, description: 'no connection left' });
  });

  it('[core:listener-reconnects] a connection that ends without error (end() called from outside) also drops the listener: resync, listener back and a new event', async () => {
    const created: Client[] = [];
    const feed = newFeed({
      reconnectDelay: () => 5,
      createClient: (config) => {
        const client = new Client(config);
        created.push(client);
        return client;
      },
    });
    const received = collector();
    const off = await feed.subscribe(received.listener);
    const [pid] = await feedConnections();

    await created[0]?.end();
    await waitFor(() => received.resyncs() === 1, { timeoutMs: TIMEOUT, description: 'the resync after the end' });
    const [newPid] = await feedConnections();
    expect(newPid).toBeDefined();
    expect(newPid).not.toBe(pid);
    const id = await insertActivityRow();
    await waitFor(() => received.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the event after the return' });
    expect(created).toHaveLength(2);
    off();
  });

  it('[core:listener-reconnects] a late error from the old connection does not drop the new one', async () => {
    const created: Client[] = [];
    const feed = newFeed({
      reconnectDelay: () => 5,
      createClient: (config) => {
        const client = new Client(config);
        created.push(client);
        return client;
      },
    });
    const received = collector();
    const off = await feed.subscribe(received.listener);
    await terminateFeedConnections();
    await waitFor(() => received.resyncs() === 1, { timeoutMs: TIMEOUT, description: 'the listener comes back' });

    created[0]?.emit('error', new Error('late error of the old connection'));
    expect(received.resyncs()).toBe(1);
    expect(await connectionCount()).toBe(1);
    const id = await insertActivityRow();
    await waitFor(() => received.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the event on the new connection' });
    expect(created).toHaveLength(2);
    off();
  });

  it('[core:listener-reconnects] leaving during the reconnection wait cancels it: no connection comes back', async () => {
    let creations = 0;
    const lines: string[] = [];
    const feed = newFeed({
      reconnectDelay: () => 60_000,
      log: { warn: (_fields, message) => lines.push(message) },
      createClient: (config) => {
        creations += 1;
        return new Client(config);
      },
    });
    const off = await feed.subscribe(collector().listener);
    await terminateFeedConnections();
    await waitFor(() => lines.includes('change listener dropped'), { timeoutMs: TIMEOUT, description: 'the drop being noticed' });
    off();
    expect(creations).toBe(1);
    expect(await connectionCount()).toBe(0);
  });

  it('[core:listener-reconnects] a new subscribe during the wait reconnects right away: the old one receives resync, the new one does not', async () => {
    const lines: string[] = [];
    const feed = newFeed({ reconnectDelay: () => 60_000, log: { warn: (_fields, message) => lines.push(message) } });
    const old = collector();
    const offOld = await feed.subscribe(old.listener);
    await terminateFeedConnections();
    await waitFor(() => lines.includes('change listener dropped'), { timeoutMs: TIMEOUT, description: 'the drop being noticed' });

    const fresh = collector();
    const offFresh = await feed.subscribe(fresh.listener);
    expect(old.resyncs()).toBe(1);
    expect(fresh.resyncs()).toBe(0);
    const id = await insertActivityRow();
    await waitFor(() => old.changes().some((change) => change.id === id) && fresh.changes().some((change) => change.id === id), {
      timeoutMs: TIMEOUT,
      description: 'the event in the two',
    });
    offOld();
    offFresh();
  });

  it('[core:listener-reconnects] leaving during a reconnection that fails does not schedule another attempt', async () => {
    let creations = 0;
    let databaseUp = true;
    let leave = (): void => {};
    const lines: string[] = [];
    const calls: number[] = [];
    const feed = newFeed({
      reconnectDelay: (attempt) => {
        calls.push(attempt);
        return 5;
      },
      log: { warn: (_fields, message) => lines.push(message) },
      createClient: (config) => {
        creations += 1;
        if (creations === 2) leave();
        return new Client(databaseUp ? config : { ...config, connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none' });
      },
    });
    leave = await feed.subscribe(collector().listener);
    databaseUp = false;
    await terminateFeedConnections();
    await waitFor(() => lines.includes('change listener did not reconnect'), { timeoutMs: TIMEOUT, description: 'the failure attempt' });
    expect(calls).toEqual([0]);
    expect(creations).toBe(2);
    expect(lines.filter((line) => line === 'change listener did not reconnect')).toHaveLength(1);
  });

  it('[core:listener-reconnects] subscribe with the database down rejects with PersistenceError, leaving no connection and without leaking the address', async () => {
    const feed = createChangeFeed({ connectionString: 'postgres://nobody:secret-of-the-password@127.0.0.1:1/none' });
    feeds.push(feed);
    const failure = await feed.subscribe(collector().listener).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PersistenceError);
    expect(JSON.stringify(failure)).not.toContain('secret-of-the-password');
    expect(String(failure)).not.toContain('secret-of-the-password');
  });
});

describe('[core:listener-invalid-payload] notice that does not follow the contract', () => {
  it('[core:listener-invalid-payload] loose text, version 2 and an extra field are discarded without the content in the log, and the next valid event arrives', async () => {
    const lines: { fields: Record<string, unknown>; message: string }[] = [];
    const feed = newFeed({ log: { warn: (fields, message) => lines.push({ fields, message }) } });
    const received = collector();
    const off = await feed.subscribe(received.listener);

    const secret = 'content-secret-77c1';
    const valid = { v: 1, ws: fx.workspaceId, kind: 'activity', id: randomUUID() };
    for (const payload of [`loose text ${secret}`, JSON.stringify({ ...valid, v: 2, note: secret }), JSON.stringify({ ...valid, title: secret }), '']) {
      await testDb.pool.query('SELECT pg_notify($1, $2)', [EVENTS_CHANNEL, payload]);
    }
    const id = await insertActivityRow();
    await waitFor(() => received.changes().some((change) => change.id === id), { timeoutMs: TIMEOUT, description: 'the valid event' });

    expect(received.signals).toHaveLength(1);
    const discarded = lines.filter((line) => line.message === 'invalid change notice discarded');
    expect(discarded.map((line) => line.fields)).toEqual([{ discarded_count: 1 }, { discarded_count: 2 }, { discarded_count: 3 }, { discarded_count: 4 }]);
    expect(JSON.stringify(lines)).not.toContain(secret);
    off();
  });
});
