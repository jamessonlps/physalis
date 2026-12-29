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

const TITLE = 'Confidential contract Zephyrus';
const TAG = 'Tag reserved Andromeda';
const FIELD_VALUE = 'Secret value Orion';
const BULK_SPANS = ['task.bulk_update', 'task.bulk_update_undo'];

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the bulk spans');
});

function bulkSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => BULK_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:batch-spans] spans of the batch and of the undo', () => {
  it('[core:batch-spans] the batch and the undo generate the spans of the convention, with workspace, session and feature, with no title, ref, tag, value or list; the activity stores the trace_id', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    const tag = (await core.createTag(fx.ctx, { name: TAG, color: 'blue' }, 'span-tag')).response;
    const field = (await core.createField(fx.ctx, { name: 'Field reserved', type: 'text', options: [], listIds: [fx.listId] }, 'span-field')).response;
    exporter.reset();

    const { response } = await core.bulkUpdateTasks(
      fx.ctx,
      { tasks: [{ taskId: task.id, expectedRevision: 1 }], changes: { priority: 'high', addTagIds: [tag.id], fields: [{ fieldId: field.id, value: FIELD_VALUE }] } },
      'span-1',
    );
    await core.undoBulkUpdateTasks(fx.ctx, { steps: response.changed.map((item) => ({ taskId: item.id, revision: item.revision })) }, 'span-2');

    const spans = bulkSpans();
    expect(spans.map((span) => span.name)).toEqual(['task.bulk_update', 'task.bulk_update_undo']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const content of [TITLE, TAG, FIELD_VALUE, 'Zephyrus', 'Andromeda', 'Orion', task.ref, task.id, tag.id, field.id, fx.listId]) {
        expect(exported(span)).not.toContain(content);
      }
    }
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'bulk_update_tasks'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(spans[0]?.spanContext().traceId);
  });

  it('[core:batch-spans] a refusal of the request leaves the span with an error, with no content from the request', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    exporter.reset();

    await Promise.allSettled([
      core.bulkUpdateTasks({ ...fx.ctx, actorId: fx.agentActorId }, { tasks: [{ taskId: task.id, expectedRevision: 1 }], changes: { priority: 'high' } }, 'span-3'),
      core.undoBulkUpdateTasks(fx.ctx, { steps: [{ taskId: '01a1f1b2-4c96-7a9b-b984-38ec5cee7bb2', revision: 2 }] }, 'span-4'),
    ]);

    const refused = bulkSpans();
    expect(refused).toHaveLength(2);
    for (const span of refused) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [TITLE, 'Zephyrus', task.ref, task.id]) expect(exported(span)).not.toContain(content);
    }
  });
});
