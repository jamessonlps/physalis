import { activity } from '@physalis/db';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createTask } from './create-task.ts';
import { getTask } from './read-task.ts';
import { reorderTask } from './reorder-task.ts';
import { searchTasks } from '../../brain/index.ts';
import { updateTask } from './update-task.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  trace.setGlobalTracerProvider(provider);
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
  await provider.shutdown();
  trace.disable();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db);
  exporter.reset();
});

const TITLE = 'Confidential title Zephyrus';
const DESCRIPTION = 'Description confidential with password-hunter2';
const TERM = 'zephyrus';
const CONTENT = [TITLE, DESCRIPTION, 'Zephyrus', 'hunter2', TERM, 'confidential'];

const CORE_SPANS = ['task.create', 'task.read', 'task.update', 'search.lexical'];

function coreSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => CORE_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:spans-no-content] spans do core', () => {
  it('[core:spans-no-content] create, read and search generate the spans of the convention, with no title, description or term', async () => {
    const ctx = { ...fx.ctx, sessionId: 'session-42' };
    const created = await createTask(testDb.db, ctx, { listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION }, 'span-1');
    await getTask(testDb.db, fx.ctx, created.ref);
    const found = await searchTasks(testDb.db, fx.ctx, { q: TERM });

    const spans = coreSpans();
    expect(spans.map((span) => span.name)).toEqual(['task.create', 'task.read', 'search.lexical']);
    const [create, read, search] = spans;
    expect(create?.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'session-42', feature: 'tasks' });
    expect(read?.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks' });
    expect(search?.attributes).toEqual({
      workspace_id: fx.workspaceId,
      session_id: 'none',
      feature: 'search',
      'search.result_count': 1,
      'search.result_refs': [created.ref],
    });
    expect(found.items.map((item) => item.ref)).toEqual([created.ref]);
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of CONTENT) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:spans-no-content] the search that returns a snippet of the description also does not put the term or the snippet on the span', async () => {
    const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION }, 'span-passage');
    exporter.reset();

    const found = await searchTasks(testDb.db, fx.ctx, { q: 'hunter2' });

    expect(found.items.map((item) => [item.ref, item.snippet?.some((part) => part.match)])).toEqual([[created.ref, true]]);
    const spans = coreSpans();
    expect(spans.map((span) => span.name)).toEqual(['search.lexical']);
    for (const span of spans) for (const content of CONTENT) expect(exported(span)).not.toContain(content);
  });

  it('[core:spans-no-content] the activity stores the trace_id of the task.create span when the context does not carry one', async () => {
    const { id } = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE }, 'span-2');

    const [span] = coreSpans();
    const [entry] = await testDb.db.select({ traceId: activity.traceId }).from(activity).where(eq(activity.itemId, id));
    expect(span?.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(entry?.traceId).toBe(span?.spanContext().traceId);
  });

  it('[core:spans-no-content] failure spans (validation, lack of access, conflict) mark the error type, with no content or SQL', async () => {
    const outsider = { workspaceId: fx.workspaceId, actorId: (await createCoreFixture(testDb.db)).actorId };
    const results = await Promise.allSettled([
      createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, startDate: '2026-12-02', dueDate: '2026-12-01' }, 'span-3'),
      searchTasks(testDb.db, outsider, { q: TERM }),
      createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION }, 'span-4'),
    ]);
    const conflictResult = await Promise.allSettled([
      createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: 'another' }, 'span-4'),
    ]);

    expect([...results, ...conflictResult].map((result) => result.status)).toEqual(['rejected', 'rejected', 'fulfilled', 'rejected']);
    const failed = coreSpans().filter((span) => span.status.code === SpanStatusCode.ERROR);
    expect(failed.map((span) => [span.name, span.attributes['error.type']])).toEqual(
      expect.arrayContaining([
        ['task.create', 'DomainFailure'],
        ['search.lexical', 'DomainFailure'],
      ]),
    );
    expect(failed).toHaveLength(3);
    for (const span of coreSpans()) {
      for (const content of CONTENT) expect(exported(span)).not.toContain(content);
      expect(exported(span)).not.toMatch(/insert into|select /i);
    }
  });
});

const NEW_TITLE = 'New title confidential Boreas';
const NEW_DESCRIPTION = 'Description new with password-swordfish';
const DUE_DATE = '2031-07-19';
const ESTIMATE = 4321;
const UPDATE_CONTENT = [...CONTENT, NEW_TITLE, NEW_DESCRIPTION, 'Boreas', 'swordfish', DUE_DATE, 'urgent', 'milestone'];

function updateSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => span.name === 'task.update');
}

describe('[core:update-spans-no-content] spans do update_task', () => {
  it('[core:update-spans-no-content] the update generates task.update with the attributes of the convention and no title, description or field value', async () => {
    const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION }, 'span-u1');
    exporter.reset();

    await updateTask(
      testDb.db,
      { ...fx.ctx, sessionId: 'session-7' },
      {
        taskId: created.id,
        expectedRevision: 1,
        changes: {
          title: NEW_TITLE,
          descriptionMd: NEW_DESCRIPTION,
          statusId: fx.statusIds.active,
          priority: 'urgent',
          taskType: 'milestone',
          dueDate: DUE_DATE,
          assigneeActorId: fx.agentActorId,
          estimateMinutes: ESTIMATE,
        },
      },
      'span-u2',
    );

    const spans = updateSpans();
    expect(spans).toHaveLength(1);
    const [span] = spans;
    if (span === undefined) throw new Error('span task.update missing');
    expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'session-7', feature: 'tasks' });
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    for (const content of [...UPDATE_CONTENT, fx.statusIds.active, fx.agentActorId]) expect(exported(span)).not.toContain(content);
    expect(Object.values(span.attributes)).not.toContain(ESTIMATE);
    expect(Object.values(span.attributes)).not.toContain(String(ESTIMATE));
  });

  it('[core:update-spans-no-content] the update activity stores the trace_id of the task.update span', async () => {
    const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE }, 'span-u3');
    exporter.reset();

    await updateTask(testDb.db, fx.ctx, { taskId: created.id, expectedRevision: 1, changes: { title: NEW_TITLE } }, 'span-u4');

    const [span] = updateSpans();
    const entries = await testDb.db.select({ operation: activity.operation, traceId: activity.traceId }).from(activity).where(eq(activity.itemId, created.id));
    expect(span?.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(entries.find((entry) => entry.operation === 'update_task')?.traceId).toBe(span?.spanContext().traceId);
  });

  it('[core:update-spans-no-content] failure spans (revision conflict, validation, idempotency) mark only the error type, with no content or SQL', async () => {
    const created = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE }, 'span-u5');
    await updateTask(testDb.db, fx.ctx, { taskId: created.id, expectedRevision: 1, changes: { title: NEW_TITLE } }, 'span-u6');
    exporter.reset();

    const results = await Promise.allSettled([
      updateTask(testDb.db, fx.ctx, { taskId: created.id, expectedRevision: 1, changes: { descriptionMd: NEW_DESCRIPTION } }, 'span-u7'),
      updateTask(testDb.db, fx.ctx, { taskId: created.id, expectedRevision: 2, changes: { title: NEW_TITLE, startDate: DUE_DATE, dueDate: '2031-07-01' } }, 'span-u8'),
      updateTask(testDb.db, fx.ctx, { taskId: created.id, expectedRevision: 1, changes: { title: 'Boreas other' } }, 'span-u6'),
    ]);

    const errors = results.map((result) => {
      if (result.status === 'fulfilled') return 'approved';
      return result.reason instanceof DomainFailure ? result.reason.error : 'other error';
    });
    expect(errors).toEqual([
      { kind: 'conflict', reason: 'revision' },
      { kind: 'validation', issues: [{ path: ['changes', 'startDate'], code: 'start_after_due' }] },
      { kind: 'conflict', reason: 'idempotency' },
    ]);
    const spans = updateSpans();
    expect(spans.map((span) => [span.status.code, span.attributes['error.type']])).toEqual([
      [SpanStatusCode.ERROR, 'DomainFailure'],
      [SpanStatusCode.ERROR, 'DomainFailure'],
      [SpanStatusCode.ERROR, 'DomainFailure'],
    ]);
    for (const span of spans) {
      for (const content of UPDATE_CONTENT) expect(exported(span)).not.toContain(content);
      expect(Object.values(span.attributes)).not.toContain(ESTIMATE);
      expect(Object.values(span.attributes)).not.toContain(String(ESTIMATE));
      expect(exported(span)).not.toMatch(/update "|select |insert into/i);
    }
  });
});

describe('spans do reorder_task', () => {
  const reorderSpans = () => exporter.getFinishedSpans().filter((span) => span.name === 'task.reorder');

  it('the reorder generates task.reorder with the attributes of the convention, with no title, description, or ids of the neighbors and the status (only the three attributes), and the activity stores its trace_id', async () => {
    const first = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION }, 'span-r1');
    const second = await createTask(testDb.db, fx.ctx, { listId: fx.listId, title: NEW_TITLE }, 'span-r2');
    exporter.reset();

    await reorderTask(
      testDb.db,
      { ...fx.ctx, sessionId: 'session-9' },
      { taskId: second.id, expectedRevision: 1, statusId: fx.statusIds.active, beforeTaskId: null, afterTaskId: null },
      'span-r3',
    );
    await expect(
      reorderTask(testDb.db, fx.ctx, { taskId: second.id, expectedRevision: 2, beforeTaskId: first.id, afterTaskId: null }, 'span-r4'),
    ).rejects.toBeInstanceOf(DomainFailure);

    const spans = reorderSpans();
    expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.ERROR]);
    const [moved, refused] = spans;
    if (moved === undefined || refused === undefined) throw new Error('task.reorder spans missing');
    expect(moved.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'tasks' });
    expect(refused.attributes['error.type']).toBe('DomainFailure');
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [...UPDATE_CONTENT, first.id, fx.statusIds.active]) expect(exported(span)).not.toContain(content);
      expect(Object.values(span.attributes)).not.toContain(ESTIMATE);
      expect(Object.values(span.attributes)).not.toContain(String(ESTIMATE));
    }
    const entries = await testDb.db.select({ operation: activity.operation, traceId: activity.traceId }).from(activity).where(eq(activity.itemId, second.id));
    expect(entries.find((entry) => entry.operation === 'reorder_task')?.traceId).toBe(moved.spanContext().traceId);
  });
});
