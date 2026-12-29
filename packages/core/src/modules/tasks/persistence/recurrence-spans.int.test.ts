import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Recurrence spans workspace');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const NOW = new Date('2026-11-17T15:00:00.000Z');
const RECURRENCE_SPANS = ['task_recurrence.get', 'task_recurrence.set', 'task_recurrence.spawn'];
const CONTENT = [SECRET, 'Zephyrus', 'weekly', 'weekdays', 'every_n_days', '2026-11-', 'anchorDay'];

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:recurrence-spans] spans of the recurrence', () => {
  it('[core:recurrence-spans] reading, writing and the occurrence generate the spans of the convention, without rule, title or date', async () => {
    const target = await createTaskViaCore(testDb.db, {
      workspaceId: fx.workspaceId,
      actorId: fx.actorId,
      listId: fx.listId,
      title: SECRET,
      dueDate: '2026-11-20',
    });
    exporter.reset();

    await core.setTaskRecurrence(fx.ctx, target.id, { recurrence: { rule: { kind: 'weekly', weekdays: [1, 4] }, from: 'due' } }, 'rule-1', NOW);
    await core.getTaskRecurrence(fx.ctx, target.ref);
    await core.updateTask(fx.ctx, { taskId: target.id, expectedRevision: target.revision, changes: { statusId: fx.statusIds.closed } }, 'close-1', NOW);

    const spans = exporter.getFinishedSpans();
    const recurrence = spans.filter((span) => RECURRENCE_SPANS.includes(span.name));
    expect(recurrence.map((span) => span.name)).toEqual(['task_recurrence.set', 'task_recurrence.get', 'task_recurrence.spawn']);
    for (const span of recurrence) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'recurrence' });
    }
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of CONTENT) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:recurrence-spans] the refusals (agent, invalid rule, nonexistent task) leave the span with an error and without the rule of the request', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRET });
    exporter.reset();

    await Promise.allSettled([
      core.setTaskRecurrence({ ...fx.ctx, actorId: fx.agentActorId }, target.id, { recurrence: { rule: { kind: 'daily' }, from: 'due' } }, 'rule-2', NOW),
      core.setTaskRecurrence(fx.ctx, target.id, { recurrence: { rule: { kind: 'every_n_days', interval: 0 }, from: 'due' } }, 'rule-3', NOW),
      core.getTaskRecurrence(fx.ctx, '019a0000-0000-7000-8000-00000000dead'),
    ]);

    const spans = exporter.getFinishedSpans().filter((span) => RECURRENCE_SPANS.includes(span.name));
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of CONTENT) expect(exported(span)).not.toContain(content);
    }
  });
});
