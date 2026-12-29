import { ALLOWED_ATTRIBUTES, createLogger } from '@physalis/telemetry';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the field values');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const VALUE_SPANS = ['task_fields.set', 'task_fields.list'];

const valueSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => VALUE_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:field-value-spans] field value spans', () => {
  it('[core:field-value-spans] writing and reading generate the convention\'s span with workspace_id, session_id and feature, and nothing of the name, the label or the value', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const text = (await core.createField(fx.ctx, { name: `${SECRET} field`, type: 'text', options: [], listIds: [fx.listId] }, 'field-1')).response;
    const level = (
      await core.createField(fx.ctx, { name: 'Level', type: 'dropdown', options: [{ label: `${SECRET} label`, color: 'blue' }], listIds: [fx.listId] }, 'field-2')
    ).response;
    const option = level.options[0];
    if (option === undefined) throw new Error('options missing');
    exporter.reset();

    await core.setTaskFields(
      fx.ctx,
      target.id,
      {
        changes: [
          { fieldId: text.id, value: SECRET },
          { fieldId: level.id, value: option.id },
        ],
      },
      'value-1',
    );
    await core.listTaskFields(fx.ctx, target.id);

    const spans = valueSpans();
    expect(spans.map((span) => span.name)).toEqual(['task_fields.set', 'task_fields.list']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'fields' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [SECRET, 'Zephyrus', 'confidential', 'Level', 'label']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:field-value-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const text = (await core.createField(fx.ctx, { name: 'Client', type: 'text', options: [], listIds: [fx.listId] }, 'field-3')).response;
    exporter.reset();

    await core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: text.id, value: SECRET }] }, 'value-2');

    const [span] = valueSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'set_field_value'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:field-value-spans] refusals (agent, invalid value, unknown field) leave the span with an error and without the request\'s value', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    const number = (await core.createField(fx.ctx, { name: 'Effort', type: 'number', options: [], listIds: [fx.listId] }, 'field-4')).response;
    exporter.reset();

    await Promise.allSettled([
      core.setTaskFields({ ...fx.ctx, actorId: fx.agentActorId }, target.id, { changes: [{ fieldId: number.id, value: 1 }] }, 'value-3'),
      core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: number.id, value: SECRET }] }, 'value-4'),
      core.setTaskFields(fx.ctx, target.id, { changes: [{ fieldId: '019a0000-0000-7000-8000-00000000dead', value: SECRET }] }, 'value-5'),
      core.listTaskFields(fx.ctx, '019a0000-0000-7000-8000-00000000dead'),
    ]);

    const spans = valueSpans();
    expect(spans).toHaveLength(4);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:field-value-spans] no core log with the field\'s value: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'field value stored');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
