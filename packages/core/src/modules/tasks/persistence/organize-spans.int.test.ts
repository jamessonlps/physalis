import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createList, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
let destinationId: string;

const TITLE = 'Confidential contract Zephyrus';
const DESCRIPTION = 'Secret clause Andromeda';
const ORGANIZE_SPANS = ['task.move', 'task.move_undo', 'task.set_parent'];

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
  fx = await createCoreFixture(testDb.db, 'Organize spans workspace');
  destinationId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Reserved List Orion', position: 'a1' })).list.id;
});

function organizeSpans(): ReadableSpan[] {
  return exporter.getFinishedSpans().filter((span) => ORGANIZE_SPANS.includes(span.name));
}

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:organize-spans-no-content] spans of move, undo and reparent', () => {
  it('[core:organize-spans-no-content] each write generates the span of the convention, with workspace, session and feature, with no title, description, ref or list', async () => {
    const mother = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE, descriptionMd: DESCRIPTION });
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: `${TITLE} 2` });
    exporter.reset();

    await core.setTaskParent(fx.ctx, { taskId: task.id, expectedRevision: 1, parentTaskId: mother.id }, 'span-1');
    const moved = await core.moveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: 1 }], toListId: destinationId }, 'span-2');
    await core.undoMoveTasks(fx.ctx, { moves: moved.response.moved.map((item) => ({ taskId: item.id, revision: item.revision })) }, 'span-3');

    const spans = organizeSpans();
    expect(spans.map((span) => span.name)).toEqual(['task.set_parent', 'task.move', 'task.move_undo']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [TITLE, DESCRIPTION, 'Zephyrus', 'Andromeda', 'Orion', mother.ref, task.ref, destinationId, fx.listId, mother.id, task.id]) {
        expect(exported(span)).not.toContain(content);
      }
    }
  });

  it('[core:organize-spans-no-content] the activity stores the trace_id of the span; a refusal leaves the span with an error, with no content from the request', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: TITLE });
    exporter.reset();

    await core.moveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }], toListId: destinationId }, 'span-4');
    await Promise.allSettled([
      core.moveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: 1 }], toListId: destinationId }, 'span-5'),
      core.setTaskParent({ ...fx.ctx, actorId: fx.agentActorId }, { taskId: task.id, expectedRevision: 2, parentTaskId: null }, 'span-6'),
    ]);

    const [moveSpan, ...refused] = organizeSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'move_tasks'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(moveSpan?.spanContext().traceId);
    expect(refused).toHaveLength(2);
    for (const span of refused) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [TITLE, 'Zephyrus', task.ref, task.id, destinationId]) expect(exported(span)).not.toContain(content);
    }
  });
});
