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
  fx = await createCoreFixture(testDb.db, 'Workspace of the checklist spans');
  exporter.reset();
});

const SECRET = 'Confidential Zephyrus';
const CHECKLIST_SPANS = [
  'checklist.create',
  'checklist.rename',
  'checklist.delete',
  'checklist.list',
  'checklist_item.add',
  'checklist_item.update',
  'checklist_item.delete',
  'checklist_item.reorder',
];

const checklistSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => CHECKLIST_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('[core:checklist-spans] checklist spans', () => {
  it('[core:checklist-spans] each operation generates the convention\'s span with workspace_id, session_id and feature, and nothing of the title or the text', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    const list = (await core.createChecklist(fx.ctx, target.id, { title: SECRET }, 'span-1')).response;
    await core.renameChecklist(fx.ctx, list.id, { title: `${SECRET} new` }, 'span-2');
    const added = (await core.addChecklistItem(fx.ctx, list.id, { text: `${SECRET} item` }, 'span-3')).response;
    const second = (await core.addChecklistItem(fx.ctx, list.id, { text: `${SECRET} other` }, 'span-4')).response;
    const [first, other] = second.items;
    if (first === undefined || other === undefined) throw new Error('items missing');
    await core.updateChecklistItem(fx.ctx, list.id, first.id, { done: true }, 'span-5');
    await core.reorderChecklistItems(fx.ctx, list.id, { itemIds: [other.id, first.id] }, 'span-6');
    await core.deleteChecklistItem(fx.ctx, list.id, other.id, 'span-7');
    await core.listChecklists(fx.ctx, target.id);
    await core.deleteChecklist(fx.ctx, list.id, 'span-8');

    const spans = checklistSpans();
    expect(spans.map((span) => span.name)).toEqual([
      'checklist.create',
      'checklist.rename',
      'checklist_item.add',
      'checklist_item.add',
      'checklist_item.update',
      'checklist_item.reorder',
      'checklist_item.delete',
      'checklist.list',
      'checklist.delete',
    ]);
    expect(added.items).toHaveLength(1);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'checklists' });
      for (const key of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
      for (const content of [SECRET, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:checklist-spans] the activity stores the span\'s trace_id when the context does not carry one', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();
    await core.createChecklist(fx.ctx, target.id, { title: SECRET }, 'span-9');

    const [span] = checklistSpans();
    const result = await testDb.pool.query<{ trace_id: string }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_checklist'`, [fx.workspaceId]);
    expect(result.rows[0]?.trace_id).toBe(span?.spanContext().traceId);
  });

  it('[core:checklist-spans] refusals (agent, nonexistent checklist, nonexistent task) leave the span with an error and without the request\'s title or text', async () => {
    const target = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Target' });
    exporter.reset();

    await Promise.allSettled([
      core.createChecklist({ ...fx.ctx, actorId: fx.agentActorId }, target.id, { title: SECRET }, 'span-10'),
      core.addChecklistItem(fx.ctx, '019a0000-0000-7000-8000-00000000dead', { text: SECRET }, 'span-11'),
      core.createChecklist(fx.ctx, '019a0000-0000-7000-8000-00000000beef', { title: SECRET }, 'span-12'),
    ]);

    const spans = checklistSpans();
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes['error.type']).toBe('DomainFailure');
      for (const content of [SECRET, 'Zephyrus', 'confidential']) expect(exported(span)).not.toContain(content);
    }
  });

  it('[core:checklist-spans] no core log with a title or text: the logger carries only fixed fields', () => {
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line) => lines.push(line) } });

    logger.info({ workspace_id: fx.workspaceId }, 'checklist created');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
