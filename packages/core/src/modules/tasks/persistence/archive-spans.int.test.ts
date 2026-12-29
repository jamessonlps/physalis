import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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

const TITLE = 'Confidential contract Zephyrus';
const SEARCH = 'Zephyrus';
const ARCHIVE_SPANS = ['task.archive', 'task.restore', 'task.list_archived'];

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of archiving');
});

function archiveSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => ARCHIVE_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:archive-spans-no-content] spans of archiving, restoring and listing the archived', () => {
  it('[core:archive-spans-no-content] each operation generates the span of the convention, with workspace, session and feature, without title, ref, search or ids', async () => {
    const mother = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    const child = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: `${TITLE} child`, parentTaskId: mother.id });
    exporter.reset();

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: 1 }] }, 'span-1');
    await core.listArchivedTasks(fx.ctx, { q: SEARCH });
    await core.restoreTasks(fx.ctx, { taskIds: [mother.id] }, 'span-2');

    const spans = archiveSpans();
    expect(spans.map((span) => span.name)).toEqual(['task.archive', 'task.list_archived', 'task.restore']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [TITLE, SEARCH, 'confidential', mother.ref, child.ref, mother.id, child.id, fx.listId]) {
        expect(exported(span)).not.toContain(content);
      }
    }
  });

  it('[core:archive-spans-no-content] the activity keeps the trace_id of the span of each write; the refusal leaves the span with an error, without any request content', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    exporter.reset();

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }] }, 'span-3');
    await core.restoreTasks(fx.ctx, { taskIds: [task.id] }, 'span-4');
    await Promise.allSettled([
      core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }] }, 'span-5'),
      core.restoreTasks({ ...grant.ctx, sessionId: grant.sessionId }, { taskIds: [task.id] }, 'span-6'),
    ]);

    const [archiveSpan, restoreSpan, ...refused] = archiveSpans();
    const result = await testDb.pool.query<{ operation: string; trace_id: string }>(
      `SELECT operation, trace_id FROM activity WHERE workspace_id = $1 AND operation IN ('archive_task', 'restore_task') ORDER BY created_at, id`,
      [fx.workspaceId],
    );
    expect(result.rows.map((row) => [row.operation, row.trace_id])).toEqual([
      ['archive_task', archiveSpan?.spanContext().traceId],
      ['restore_task', restoreSpan?.spanContext().traceId],
    ]);
    expect(refused).toHaveLength(2);
    for (const span of refused) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [TITLE, 'Zephyrus', task.ref, task.id]) expect(exported(span)).not.toContain(content);
    }
    expect(refused.map((span) => span.attributes['session_id'])).toContain(grant.sessionId);
  });
});
