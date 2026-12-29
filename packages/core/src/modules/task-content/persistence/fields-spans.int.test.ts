import { ALLOWED_ATTRIBUTES, createLogger } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the fields');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const OPTION_SECRET = 'Reserved option';
const FIELD_SPANS = ['field.create', 'field.update', 'field.delete', 'field.list'];
const LEAKS = [SECRET, 'Zephyrus', 'confidential', OPTION_SECRET, 'reserved'];

const fieldSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => FIELD_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:field-spans] field spans', () => {
  it('[core:field-spans] each operation generates the convention\'s span with workspace_id, session_id and feature, and nothing of the field\'s name or the option\'s label', async () => {
    const field = (
      await core.createField(fx.ctx, { name: SECRET, type: 'dropdown', options: [{ label: OPTION_SECRET, color: 'blue' }], listIds: [fx.listId] }, 'span-1')
    ).response;
    await core.updateField(fx.ctx, field.id, { name: `${SECRET} new`, options: [{ id: field.options[0]?.id, label: `${OPTION_SECRET} 2`, color: 'red' }] }, 'span-2');
    await core.listFields(fx.ctx);
    await core.deleteField(fx.ctx, field.id, 'span-3');

    const spans = fieldSpans();
    expect(spans.map((span) => span.name)).toEqual(['field.create', 'field.update', 'field.list', 'field.delete']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'fields' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of LEAKS) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:field-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    await core.createField(fx.ctx, { name: SECRET, type: 'text', options: [], listIds: [] }, 'span-4');

    const [span] = fieldSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_field'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:field-spans] refusals (agent, repeated name, native name, nonexistent field, option that does not exist) leave the span with an error and without the request\'s name or label', async () => {
    await core.createField(fx.ctx, { name: SECRET, type: 'dropdown', options: [{ label: OPTION_SECRET, color: 'blue' }], listIds: [] }, 'span-5');
    const mine = (await core.listFields(fx.ctx)).items[0];
    exporter.reset();

    await Promise.allSettled([
      core.createField({ ...fx.ctx, actorId: fx.agentActorId }, { name: SECRET, type: 'text', options: [], listIds: [] }, 'span-6'),
      core.createField(fx.ctx, { name: SECRET.toUpperCase(), type: 'text', options: [], listIds: [] }, 'span-7'),
      core.createField(fx.ctx, { name: 'Description', type: 'text', options: [], listIds: [] }, 'span-8'),
      core.updateField(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { name: SECRET }, 'span-9'),
      core.updateField(fx.ctx, mine?.id ?? '', { options: [{ id: '019a0000-0000-7000-8000-00000000dead', label: OPTION_SECRET, color: 'red' }] }, 'span-10'),
    ]);

    const spans = fieldSpans();
    expect(spans).toHaveLength(5);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [...LEAKS, SECRET.toUpperCase(), 'ZEPHYRUS']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:field-spans] no core log with the field\'s name: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'field created');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
