import { JOB_PAYLOAD_VERSION } from '@physalis/contracts';
import { reminders } from '@physalis/db';
import { ALLOWED_ATTRIBUTES, createLogger } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { cleanupNotifications, dispatchDueReminders } from './reminder-dispatch.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let bindings: JobBindings;

const NOW = new Date('2026-11-15T12:00:00.000Z');
const MINUTE = 60_000;
const SECRET = 'Confidential Zephyrus';
const FIRE_AT = '2026-11-15T12:01:00.000Z';

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
  bindings = openJobBindings(testDb.connectionString, { now: () => new Date(NOW.getTime() + 2 * MINUTE) });
});

afterAll(async () => {
  await bindings.close();
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the reminders');
  exporter.reset();
});

const REMINDER_SPANS = [
  'reminder.create',
  'reminder.list',
  'reminder.delete',
  'reminder.retry',
  'reminder.dispatch',
  'notification.list',
  'notification.unread_count',
  'notification.read',
  'notification.read_all',
  'notification.cleanup',
];

const reminderSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => REMINDER_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:reminder-spans] spans for reminders and notifications', () => {
  it('[core:reminder-spans] each operation generates the convention\'s span, the dispatch carries the counters, and there is no title, ref or time', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRET, dueDate: '2026-11-20' });
    exporter.reset();

    const scheduled = (await core.createReminder(fx.ctx, target.ref, { kind: 'at', at: FIRE_AT }, randomUUID(), NOW)).response;
    const failed = (await core.createReminder(fx.ctx, target.id, { kind: 'before_due', daysBefore: 1, time: '09:37' }, randomUUID(), NOW)).response;
    await core.listReminders(fx.ctx, target.ref);
    await testDb.db.update(reminders).set({ state: 'failed', errorCode: 'dispatch_failed' }).where(eq(reminders.id, failed.id));
    await core.retryReminder(fx.ctx, failed.id, randomUUID(), new Date(NOW.getTime() + 5 * MINUTE));
    await dispatchDueReminders(testDb.db, fx.workspaceId, new Date(NOW.getTime() + 2 * MINUTE), { lastAttempt: false });
    const [notification] = (await core.listNotifications(fx.ctx, {})).items;
    if (notification === undefined) throw new Error('notification missing');
    await core.countUnreadNotifications(fx.ctx);
    await core.markNotificationRead(fx.ctx, notification.id, randomUUID(), NOW);
    await core.markTaskNotificationsRead(fx.ctx, target.ref, randomUUID(), NOW);
    await core.markAllNotificationsRead(fx.ctx, randomUUID(), NOW);
    await core.deleteReminder(fx.ctx, scheduled.id, randomUUID(), NOW);
    await cleanupNotifications(testDb.db, fx.workspaceId, NOW);

    const spans = reminderSpans();
    expect(spans.map((span) => span.name)).toEqual([
      'reminder.create',
      'reminder.create',
      'reminder.list',
      'reminder.retry',
      'reminder.dispatch',
      'notification.list',
      'notification.unread_count',
      'notification.read',
      'notification.read',
      'notification.read_all',
      'reminder.delete',
      'notification.cleanup',
    ]);
    const base = { workspace_id: fx.workspaceId, session_id: 'none', feature: 'reminders' };
    for (const span of spans) {
      if (span.name === 'reminder.dispatch') {
        expect(span.attributes).toEqual({ ...base, 'reminder.sent_count': 1, 'reminder.recovered_count': 0, 'reminder.skipped_count': 0, 'reminder.failed_count': 0 });
      } else {
        expect(span.attributes).toEqual(base);
      }
      for (const name of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(name), name).toBe(true);
      for (const content of [SECRET, 'Zephyrus', target.ref, FIRE_AT, '09:37', '2026-11-20']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:reminder-spans] refusals leave the span with an error and without the request\'s value', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRET });
    exporter.reset();

    await Promise.allSettled([
      core.createReminder(fx.ctx, target.ref, { kind: 'at', at: '2026-11-15T11:37:00.000Z' }, randomUUID(), NOW),
      core.createReminder(fx.ctx, target.ref, { kind: 'before_due', daysBefore: 1, time: '09:37' }, randomUUID(), NOW),
      core.listNotifications({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, {}),
    ]);

    const spans = reminderSpans();
    expect(spans.map((span) => span.name).sort()).toEqual(['notification.list', 'reminder.create', 'reminder.create']);
    for (const span of spans) {
      expect(span.status.code).toBe(2);
      for (const content of [SECRET, target.ref, '11:37', '09:37']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:reminder-spans] the log of the handler that failed carries only the queue, the job, the attempt and the counter: no title, ref or time', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRET });
    const fireAt = new Date(NOW.getTime() - MINUTE);
    await testDb.db.insert(reminders).values({ workspaceId: fx.workspaceId, itemId: target.id, authorActorId: fx.actorId, triggerKind: 'at', at: fireAt, fireAt });
    const name = `refusal_${randomUUID().replaceAll('-', '')}`;
    await testDb.pool.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.item_id = '${target.id}' THEN RAISE EXCEPTION '${SECRET} ${target.ref}'; END IF; RETURN NEW; END $$`);
    await testDb.pool.query(`CREATE TRIGGER ${name} BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION ${name}()`);
    const lines: string[] = [];
    const log = createLogger({ destination: { write: (line) => lines.push(line) } });
    const handler = bindings.handlers.find((candidate) => candidate.queue === 'reminders.dispatch');
    try {
      await expect(
        handler?.execute({ version: JOB_PAYLOAD_VERSION, workspaceId: fx.workspaceId }, { jobId: 'job-do-log', queue: 'reminders.dispatch', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log }),
      ).rejects.toThrow('reminders did not go out in this attempt');
    } finally {
      await testDb.pool.query(`DROP TRIGGER ${name} ON notifications`);
      await testDb.pool.query(`DROP FUNCTION ${name}()`);
    }

    expect(lines).toHaveLength(1);
    for (const content of [SECRET, 'Zephyrus', target.ref, fireAt.toISOString()]) expect(lines.join('')).not.toContain(content);
  });
});
