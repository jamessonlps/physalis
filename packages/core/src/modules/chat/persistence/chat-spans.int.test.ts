import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { createCoreFixture, createTaskViaCore, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { trace } from '@opentelemetry/api';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the chat spans');
  exporter.reset();
});

const SECRETS = {
  title: 'Andromeda confidential title',
  question: 'Orion confidential question',
  answer: 'Cassiopeia confidential answer',
  task: 'Pegasus confidential task',
  note: 'Draco confidential note',
  query: 'Lyra confidential search',
};

function exported(span: ReadableSpan): string {
  return JSON.stringify({ name: span.name, attributes: span.attributes, events: span.events, links: span.links, status: span.status });
}

const chatSpans = (): ReadableSpan[] => exporter.getFinishedSpans().filter((span) => /^chat[._]/.test(span.name));

describe('chat spans in the core', () => {
  it('[core:chat-no-data-in-span] conversations, turn, rating and sources produce the spans of the convention without question, answer, title, excerpt or ids', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: SECRETS.task });
    exporter.reset();
    const id = (await core.createConversation(fx.ctx, { title: SECRETS.title }, randomUUID())).response.id;
    await core.listConversations(fx.ctx, {});
    const turn = await core.startChatTurn(fx.ctx, id, {
      kind: 'send',
      messageId: randomUUID(),
      text: SECRETS.question,
      context: [{ kind: 'task', id: task.id }],
      providerKind: 'cloud',
      provider: 'openai',
      model: 'cloud-model',
    });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    await core.finishChatTurn(fx.ctx, id, turn.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: SECRETS.answer }], usageId: null, traceId: null, errorCode: null });
    await core.getConversation(fx.ctx, id, {});
    await core.renameConversation(fx.ctx, id, { title: `${SECRETS.title} 2` }, randomUUID());
    await core.rateChatMessage(fx.ctx, id, turn.assistantMessageId, { rating: 'down', reason: 'other', note: SECRETS.note }, randomUUID());
    await core.unrateChatMessage(fx.ctx, id, turn.assistantMessageId, randomUUID());
    await core.readChatSource(fx.ctx, task.ref, { hideLocalOnly: true, query: SECRETS.query });
    await core.describeChatSources(fx.ctx, [task.ref], { hideLocalOnly: true });
    await core.listChatTasks(fx.ctx, { listId: fx.listId, filters: { q: SECRETS.query } }, { hideLocalOnly: true });
    await core.expandChatContext(fx.ctx, task.ref, 1, { hideLocalOnly: true });
    await core.listChatContextOptions(fx.ctx, { q: SECRETS.query, limit: 20 });
    expect((await core.exportChatConversation(fx.ctx, id, { format: 'md' })).markdown).toContain(SECRETS.answer);
    await core.getChatUsage(fx.ctx, id, { providerKind: () => 'cloud', modelName: (_provider, model) => model });
    await domainErrorOf(core.getConversation({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, id, {}));
    await core.deleteConversation(fx.ctx, id, randomUUID());

    const spans = chatSpans();
    expect(new Set(spans.map((span) => span.name))).toEqual(
      new Set([
        'chat.conversation_create',
        'chat.conversation_list',
        'chat.turn_start',
        'chat.turn_finish',
        'chat.conversation_read',
        'chat.conversation_rename',
        'chat.rate',
        'chat.unrate',
        'chat.source_read',
        'chat.sources_describe',
        'chat.tasks_list',
        'chat.context_expand',
        'chat.context_options',
        'chat_export.run',
        'chat_usage.read',
        'chat.conversation_delete',
      ]),
    );
    for (const span of spans) {
      expect(span.attributes['feature']).toBe('chat');
      expect(span.attributes['workspace_id']).toBe(fx.workspaceId);
      for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
      for (const content of [...Object.values(SECRETS), 'Orion', 'Cassiopeia', task.id, task.ref, id, turn.assistantMessageId, fx.listId, fx.actorId]) {
        expect(exported(span)).not.toContain(content);
      }
    }
    const start = spans.find((span) => span.name === 'chat.turn_start');
    expect(start?.attributes).toMatchObject({ 'chat.outcome': 'started', 'chat.source_count': 1 });
    expect(spans.find((span) => span.name === 'chat.turn_finish')?.attributes['chat.outcome']).toBe('done');
    expect(spans.find((span) => span.name === 'chat.sources_describe')?.attributes['chat.source_count']).toBe(1);
  });
});
