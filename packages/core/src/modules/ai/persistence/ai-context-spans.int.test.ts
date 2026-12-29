import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { randomUUID } from 'node:crypto';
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
  fx = await createCoreFixture(testDb.db, 'AI context spans workspace');
  exporter.reset();
});

const SECRETS = {
  title: 'Zephyrus confidential title',
  description: 'Quasar confidential description',
  comment: 'Nebula confidential comment',
  checklist: 'Pulsar confidential item',
  tag: 'Cometa confidential tag',
  field: 'Galaxy confidential field',
  option: 'Eclipse confidential option',
};
const CONTEXT_SPANS = ['ai_context.task', 'ai_context.list'];
const contextSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => CONTEXT_SPANS.includes(span.name));

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

describe('spans of the AI context reads in the app', () => {
  it('[core:ai-app-no-data-in-span] each read produces the span of the convention with only workspace_id, session_id and feature, without title, description, comment, tag, field or ids', async () => {
    const task = await createTaskViaCore(testDb.db, {
      workspaceId: fx.workspaceId,
      actorId: fx.actorId,
      listId: fx.listId,
      title: SECRETS.title,
      descriptionMd: SECRETS.description,
    });
    const comment = (await core.addComment(fx.ctx, task.id, { bodyMd: SECRETS.comment }, randomUUID())).response;
    const checklist = (await core.createChecklist(fx.ctx, task.id, { title: 'List' }, randomUUID())).response;
    await core.addChecklistItem(fx.ctx, checklist.id, { text: SECRETS.checklist }, randomUUID());
    const tag = (await core.createTag(fx.ctx, { name: SECRETS.tag, color: 'red' }, randomUUID())).response;
    const field = (
      await core.createField(fx.ctx, { name: SECRETS.field, type: 'dropdown', options: [{ label: SECRETS.option, color: 'blue' }], listIds: [fx.listId] }, randomUUID())
    ).response;
    exporter.reset();

    await core.getTaskAiContext(fx.ctx, task.id, 'description');
    await core.getTaskAiContext(fx.ctx, task.ref, 'subtasks');
    await core.getListAiContext(fx.ctx, fx.listId);

    const spans = contextSpans();
    expect(spans.map((span) => span.name)).toEqual(['ai_context.task', 'ai_context.task', 'ai_context.list']);
    for (const span of spans) {
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'ai' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
      for (const content of [...Object.values(SECRETS), 'Zephyrus', 'Quasar', task.id, task.ref, comment.id, checklist.id, tag.id, field.id, fx.listId, fx.spaceId, fx.actorId]) {
        expect(exported(span)).not.toContain(content);
      }
    }
  });

  it('[core:ai-app-no-data-in-span] the refusals (agent, non-existent task, subtask, non-existent list) leave the span with an error and no text, ref or id in the event or in the message', async () => {
    const parent = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRETS.title });
    const child = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRETS.description, parentTaskId: parent.id });
    const missing = randomUUID();
    const agentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    exporter.reset();

    await domainErrorOf(core.getTaskAiContext(agentCtx, parent.id, 'description'));
    await domainErrorOf(core.getTaskAiContext(fx.ctx, missing, 'description'));
    await domainErrorOf(core.getTaskAiContext(fx.ctx, child.id, 'subtasks'));
    await domainErrorOf(core.getListAiContext(fx.ctx, missing));

    const spans = contextSpans();
    expect(spans.map((span) => span.name)).toEqual(['ai_context.task', 'ai_context.task', 'ai_context.task', 'ai_context.list']);
    for (const span of spans) {
      expect(span.status.code).toBe(SpanStatusCode.ERROR);
      expect(span.attributes).toEqual({ workspace_id: fx.workspaceId, session_id: 'none', feature: 'ai', 'error.type': 'DomainFailure' });
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const content of [SECRETS.title, SECRETS.description, parent.id, parent.ref, child.id, child.ref, missing]) expect(exported(span)).not.toContain(content);
    }
  });
});
