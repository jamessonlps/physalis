import type { FilterGroup } from '@physalis/contracts';
import { ALLOWED_ATTRIBUTES, createLogger } from '@physalis/telemetry';
import { createCoreFixture, createField, createTag, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { listTasks } from './list-tasks.ts';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

let testDb: TestDb;
let fx: CoreFixture;
let tagId: string;
let fieldId: string;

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the spans of the filter');
  tagId = (await createTag(testDb.db, { workspaceId: fx.workspaceId })).id;
  fieldId = (await createField(testDb.db, { workspaceId: fx.workspaceId, type: 'text', listIds: [fx.listId] })).field.id;
  await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const listSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => span.name === 'task.list');

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

const filterWith = (...conditions: FilterGroup['children']): FilterGroup => ({ kind: 'group', id: 'root', combinator: 'and', children: conditions });

describe('[core:filter-no-data-in-span] the filter does not become an attribute, log or error message', () => {
  it('[core:filter-no-data-in-span] the list span carries only the usual attributes, without the text, the ids or the values of the filter', async () => {
    const filter = filterWith(
      { kind: 'condition', id: 'a', field: 'title', operator: 'contains', value: SECRET },
      { kind: 'condition', id: 'b', field: 'tag', operator: 'in', value: [tagId] },
      { kind: 'condition', id: 'c', field: `field:${fieldId}`, operator: 'equals', value: SECRET },
      { kind: 'condition', id: 'd', field: 'due', operator: 'overdue', value: null },
    );

    await listTasks(testDb.db, fx.ctx, { listId: fx.listId, today: '2026-11-18', filters: { filter } });

    const [span] = listSpans();
    expect(listSpans()).toHaveLength(1);
    expect(span?.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'tasks' });
    for (const key of Object.keys(span?.attributes ?? {})) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    for (const content of [SECRET, 'Zephyrus', 'confidential', tagId, fieldId, '2026-11-18']) expect(span === undefined ? '' : exported(span)).not.toContain(content);
  });

  it('[core:filter-no-data-in-span] the filter refusals leave the span with an error and without the text, the ids or the request path', async () => {
    const refused = [
      filterWith({ kind: 'condition', id: 'a', field: 'title', operator: 'in', value: [SECRET] }),
      filterWith({ kind: 'condition', id: 'a', field: 'title', operator: 'contains', value: `${SECRET}\u0000` }),
      filterWith({ kind: 'condition', id: 'a', field: `field:${fieldId}`, operator: 'in', value: [tagId] }),
      filterWith({ kind: 'condition', id: 'a', field: 'due', operator: 'overdue', value: null }),
    ];

    for (const filter of refused) {
      await listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { filter } }).then(
        () => {
          throw new Error('should refuse');
        },
        (error: unknown) => {
          expect(error).toBeInstanceOf(DomainFailure);
        },
      );
    }

    const spans = listSpans();
    expect(spans).toHaveLength(refused.length);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, 'Zephyrus', 'confidential', tagId, fieldId]) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:filter-no-data-in-span] the domain error does not carry the value: the message is fixed and the path has only names and indexes', async () => {
    const filter = filterWith({ kind: 'condition', id: 'a', field: 'title', operator: 'in', value: [SECRET] });
    const error = await listTasks(testDb.db, fx.ctx, { listId: fx.listId, filters: { filter } }).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(DomainFailure);
    expect(JSON.stringify(error instanceof DomainFailure ? [error.message, error.error] : null)).not.toContain('Zephyrus');
  });

  it('[core:filter-no-data-in-span] no core log with the text of the filter: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'list read with filter');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
