import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getHierarchy } from '../../hierarchy/index.ts';
import { getListStatuses } from '../../hierarchy/index.ts';
import { listSubtasks } from './list-subtasks.ts';
import { listTasks } from './list-tasks.ts';
import { getMyWork } from './my-work.ts';
import { listTaskActivity } from './task-activity.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans');
  exporter.reset();
});

const TITLE = 'Secret title Chimera';
const DESCRIPTION = 'Description with password-hunter2';
const TERM = 'chimera';
const CONTENT = [TITLE, DESCRIPTION, 'Chimera', 'hunter2', TERM, 'confidential'];
const READ_SPANS = ['hierarchy.read', 'hierarchy.list_statuses', 'hierarchy.list_ids_under_root', 'task.list', 'task.subtasks', 'task.activity', 'my_work.read'];

function readSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => READ_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:reads-spans-no-content] spans of the reads', () => {
  it('[core:reads-spans-no-content] each read generates the span of the convention, with workspace, session and feature, without title, description, term or cursor', async () => {
    const ctx = { ...fx.ctx, sessionId: 'session-9' };
    const parent = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION, dueDate: '2026-11-01' });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: `${TITLE} 2` });
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: `${TITLE} child`, parentTaskId: parent.id });
    exporter.reset();

    await getHierarchy(testDb.db, ctx);
    await getListStatuses(testDb.db, ctx, fx.listId);
    const page = await listTasks(testDb.db, ctx, { listId: fx.listId, limit: 1, filters: { q: TERM } });
    await listTasks(testDb.db, ctx, { listId: fx.listId, limit: 1, filters: { q: TERM }, cursor: page.nextCursor });
    await listSubtasks(testDb.db, ctx, parent.id);
    await listTaskActivity(testDb.db, ctx, parent.id, { limit: 1 });
    await getMyWork(testDb.db, ctx, '2026-11-10', '2026-11-08');

    const spans = readSpans();
    expect(spans.map((span) => span.name)).toEqual(['hierarchy.read', 'hierarchy.list_statuses', 'task.list', 'task.list', 'task.subtasks', 'task.activity', 'my_work.read']);
    expect(spans.map((span) => span.attributes)).toEqual([
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'hierarchy' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'hierarchy' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'tasks' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'tasks' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'tasks' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'tasks' },
      { workspace_id: fx.workspaceId, session_id: 'session-9', feature: 'my_work' },
    ]);
    for (const span of spans) {
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key), key).toBe(true);
      for (const content of CONTENT) expect(exported(span), span.name).not.toContain(content);
      if (page.nextCursor !== null) expect(exported(span)).not.toContain(page.nextCursor);
      expect(exported(span)).not.toMatch(/select |insert into/i);
    }
    expect(page.nextCursor).not.toBeNull();
  });

  it('[core:reads-spans-no-content] outside an agent session the session_id is none', async () => {
    await getHierarchy(testDb.db, fx.ctx);

    expect(readSpans().map((span) => span.attributes['session_id'])).toEqual(['none']);
  });

  it('[core:reads-spans-no-content] reads that fail (not_found, validation, no access) mark only the error type, without content', async () => {
    const outsider = { workspaceId: fx.workspaceId, actorId: (await createCoreFixture(testDb.db)).actorId };
    exporter.reset();

    const reads = [
      () => listTasks(testDb.db, fx.ctx, { listId: '019a0000-0000-7000-8000-000000009999', filters: { q: TERM } }),
      () => listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { q: TERM }, cursor: `${TITLE}-cursor` }),
      () => listSubtasks(testDb.db, fx.ctx, TITLE),
      () => listTaskActivity(testDb.db, outsider, '019a0000-0000-7000-8000-000000009999', {}),
      () => getMyWork(testDb.db, fx.ctx, TITLE, '2026-11-08'),
      () => getHierarchy(testDb.db, outsider),
      () => getListStatuses(testDb.db, fx.ctx, TITLE),
    ];
    const statuses: string[] = [];
    for (const read of reads) {
      const [settled] = await Promise.allSettled([read()]);
      statuses.push(settled.status);
    }

    expect(statuses).toEqual(Array(7).fill('rejected'));
    const spans = readSpans();
    expect(spans.map((span) => [span.name, span.status.code, span.attributes['error.type']])).toEqual([
      ['task.list', SpanStatusCode.ERROR, 'DomainFailure'],
      ['task.list', SpanStatusCode.ERROR, 'DomainFailure'],
      ['task.subtasks', SpanStatusCode.ERROR, 'DomainFailure'],
      ['task.activity', SpanStatusCode.ERROR, 'DomainFailure'],
      ['my_work.read', SpanStatusCode.ERROR, 'DomainFailure'],
      ['hierarchy.read', SpanStatusCode.ERROR, 'DomainFailure'],
      ['hierarchy.list_statuses', SpanStatusCode.ERROR, 'DomainFailure'],
    ]);
    for (const span of spans) {
      for (const content of CONTENT) expect(exported(span), span.name).not.toContain(content);
    }
  });
});
