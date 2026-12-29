import { createAiRuntime, readAiEnv, type AiRuntime, type AiRuntimeResolver } from '@physalis/ai';
import {
  ChatConversationOutput,
  ChatConversationSummary,
  ChatDocEdit,
  ChatMessageOutput,
  ChatSource,
  DocOperationId,
  conflict,
  ErrorResponse,
  BRAIN_ABILITY_OFF,
  forbidden,
  notFound,
  validation,
  type AiUsageToday,
  type ChatStreamEvent,
  type SearchPage,
} from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { ALLOWED_ATTRIBUTES } from '@physalis/telemetry';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hangingStep, parseSse, partsStep, readSse, scriptedAiRuntime, slowStep, spyAiRuntime } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, MCP_TOKEN_TEXT, ORIGIN, SEARCH_HIT, TEST_AI, USER, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';
import { answerParts, ChatRuns, NO_RUN, SSE_HEADERS, sseResponse, withModelName } from './stream.ts';
import { chatToolPort } from './tools.ts';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';

const tracing = installTracing();
afterAll(async () => {
  await tracing.dispose();
});
beforeEach(() => {
  tracing.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

const BASE = `/workspaces/${WORKSPACE_ID}/chat`;
const CONVERSATION_ID = randomUUID();
const NOW = '2026-11-19T12:00:00.000Z';
const QUESTION = 'Which tasks are due this week?';
const JSON_HEADERS = { 'Content-Type': 'application/json', ...BEARER };

const summary = ChatConversationSummary.parse({ id: CONVERSATION_ID, title: 'Planning', updatedAt: NOW, preview: '' });

function userMessage(id = randomUUID()) {
  return ChatMessageOutput.parse({ id, role: 'user', status: null, markdown: QUESTION, createdAt: NOW, context: [], feedback: null });
}

function assistant(overrides: Partial<ChatMessageOutput> = {}): ChatMessageOutput {
  return ChatMessageOutput.parse({
    id: randomUUID(),
    role: 'assistant',
    status: 'done',
    markdown: 'Answer.',
    createdAt: NOW,
    toolCalls: [],
    citations: [],
    tasks: [],
    unsupportedClaims: 0,
    provider: 'fake',
    model: 'fake-chat',
    feedback: null,
    ...overrides,
  });
}

function startedTurn(overrides: Partial<StartedChatTurn> = {}): StartedChatTurn {
  return { kind: 'started', conversationId: CONVERSATION_ID, userMessage: userMessage(), assistantMessageId: randomUUID(), question: QUESTION, history: [], contextSources: [], ...overrides };
}

const SOURCE = ChatSource.parse({
  kind: 'task',
  id: SEARCH_HIT.id,
  ref: SEARCH_HIT.ref,
  title: SEARCH_HIT.title,
  revision: 3,
  where: 'Work',
  body: 'Status: To do',
  excerpt: 'passage',
  citable: true,
  localOnly: false,
  spaceIds: [],
  mentions: [],
  task: { ref: SEARCH_HIT.ref, title: SEARCH_HIT.title, statusName: 'To do', statusGroup: 'not_started', priority: null, assigneeName: null, dueDate: null },
});

const SEARCH_PAGE: SearchPage = { items: [{ ...SEARCH_HIT, kind: 'task', matched: ['lexical'] }], nextCursor: null, degraded: false, layers: ['lexical'] };
const USAGE: AiUsageToday = { day: '2026-11-19', resetsAt: '2026-11-20T03:00:00.000Z', budgets: [] };

function turnCore(turn: StartedChatTurn | Awaited<ReturnType<ApiCore['startChatTurn']>>, overrides: Partial<ApiCore> = {}) {
  const finished: FinishChatTurnInput[] = [];
  const budget = { reserved: 0, settled: 0, released: 0 };
  const finishing = { started: 0, gate: Promise.resolve() };
  const core: Partial<ApiCore> = {
    startChatTurn: vi.fn<ApiCore['startChatTurn']>(() => Promise.resolve(turn)),
    finishChatTurn: async (_ctx, _conversationId, answerId, input) => {
      finishing.started += 1;
      await finishing.gate;
      finished.push(input);
      const message = messageOutputOf(
        { id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode },
        null,
      );
      return { changed: true, message };
    },
    search: () => Promise.resolve(SEARCH_PAGE),
    describeChatSources: () => Promise.resolve([SOURCE]),
    reserveAiCall: (_ctx, input) => {
      budget.reserved += 1;
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' });
    },
    settleAiCall: (_ctx, usageId, input) => {
      budget.settled += 1;
      return Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros });
    },
    releaseAiCall: (_ctx, usageId) => {
      budget.released += 1;
      return Promise.resolve({ usageId, state: 'released' });
    },
    getAiUsage: () => Promise.resolve(USAGE),
    ...overrides,
  };
  return { core, finished, budget, finishing };
}

const send = (body: unknown, conversationId = CONVERSATION_ID, init: RequestInit = {}): [string, RequestInit] => [
  `${BASE}/conversations/${conversationId}/messages`,
  { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), ...init },
];
const retry = (body: unknown): [string, RequestInit] => [`${BASE}/conversations/${CONVERSATION_ID}/retry`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }];
const question = (overrides: Record<string, unknown> = {}) => ({ messageId: randomUUID(), text: QUESTION, context: [], provider: 'fake', model: 'fake-chat', ...overrides });

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const names = (events: readonly ChatStreamEvent[]) => events.map((event) => event.type);
const decode = (value: unknown): string => (value instanceof Uint8Array ? new TextDecoder().decode(value) : '');
async function readRest(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  let rest = '';
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decode(chunk.value);
  return rest;
}

describe('[api:chat-routes] conversations, rating and the + menu', () => {
  it('[api:chat-routes] lists, creates (repeat with the header), reads with the model name, renames and deletes', async () => {
    const listConversations = vi.fn<ApiCore['listConversations']>(() => Promise.resolve({ items: [summary], nextCursor: null }));
    const createConversation = vi.fn<ApiCore['createConversation']>().mockResolvedValueOnce({ response: summary, replayed: false }).mockResolvedValueOnce({ response: summary, replayed: true });
    const answer = assistant();
    const old = assistant({ model: 'model-that-was-removed' });
    const getConversation = vi.fn<ApiCore['getConversation']>(() =>
      Promise.resolve({ id: CONVERSATION_ID, title: 'Planning', selection: { provider: 'fake', model: 'fake-chat' }, messages: [userMessage(), answer, old], earlierCursor: null }),
    );
    const renameConversation = vi.fn<ApiCore['renameConversation']>().mockResolvedValueOnce({ response: summary, replayed: true }).mockResolvedValueOnce({ response: summary, replayed: false });
    const deleteConversation = vi.fn<ApiCore['deleteConversation']>().mockResolvedValueOnce({ response: { id: CONVERSATION_ID }, replayed: false }).mockResolvedValueOnce({ response: { id: CONVERSATION_ID }, replayed: true });
    const { app } = createTestApp({ core: { listConversations, createConversation, getConversation, renameConversation, deleteConversation } });

    const list = await app.request(`${BASE}/conversations?limit=10&cursor=abc`, { headers: BEARER });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ items: [summary], nextCursor: null });
    expect(listConversations.mock.calls[0]?.[1]).toEqual({ limit: '10', cursor: 'abc' });

    const create = (key: string) => app.request(`${BASE}/conversations`, { method: 'POST', headers: { ...JSON_HEADERS, 'Idempotency-Key': key }, body: JSON.stringify({}) });
    const first = await create('key-1');
    expect(first.status).toBe(201);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect((await create('key-1')).headers.get('Idempotency-Replayed')).toBe('true');
    expect((await app.request(`${BASE}/conversations`, { method: 'POST', headers: { ...JSON_HEADERS, 'Idempotency-Key': 'k' }, body: JSON.stringify({ extra: 1 }) })).status).toBe(422);

    const read = await app.request(`${BASE}/conversations/${CONVERSATION_ID}?before=xyz`, { headers: BEARER });
    expect(read.status).toBe(200);
    const body = ChatConversationOutput.parse(await read.json()).messages;
    expect(body.map((message) => message.modelName)).toEqual([undefined, 'Test reply', undefined]);
    expect(getConversation.mock.calls[0]?.[2]).toEqual({ before: 'xyz' });

    const rename = await app.request(`${BASE}/conversations/${CONVERSATION_ID}`, { method: 'PATCH', headers: { ...JSON_HEADERS, 'Idempotency-Key': 'r' }, body: JSON.stringify({ title: 'Week' }) });
    expect(rename.status).toBe(200);
    expect(rename.headers.get('Idempotency-Replayed')).toBe('true');
    const renamedAgain = await app.request(`${BASE}/conversations/${CONVERSATION_ID}`, { method: 'PATCH', headers: { ...JSON_HEADERS, 'Idempotency-Key': 's' }, body: JSON.stringify({ title: 'Month' }) });
    expect(renamedAgain.headers.get('Idempotency-Replayed')).toBeNull();
    const remove = () => app.request(`${BASE}/conversations/${CONVERSATION_ID}`, { method: 'DELETE', headers: { ...BEARER, 'Idempotency-Key': 'd' } });
    expect((await remove()).headers.get('Idempotency-Replayed')).toBeNull();
    expect((await remove()).headers.get('Idempotency-Replayed')).toBe('true');
    expect((await app.request(`${BASE}/conversations/not-a-uuid`, { headers: BEARER })).status).toBe(422);
    expect((await app.request(`${BASE}/conversations`)).status).toBe(401);
  });

  it('[api:chat-routes] rates and removes the rating; the + menu returns the items; 404 and 403 come from the core', async () => {
    const messageId = randomUUID();
    const rateChatMessage = vi.fn<ApiCore['rateChatMessage']>().mockResolvedValueOnce({ response: { messageId, feedback: { rating: 'up', reason: null, note: null } }, replayed: false }).mockResolvedValueOnce({
      response: { messageId, feedback: { rating: 'up', reason: null, note: null } },
      replayed: true,
    });
    const unrateChatMessage = vi.fn<ApiCore['unrateChatMessage']>().mockResolvedValueOnce({ response: { messageId, feedback: null }, replayed: true }).mockResolvedValueOnce({ response: { messageId, feedback: null }, replayed: false });
    const listChatContextOptions = vi.fn<ApiCore['listChatContextOptions']>(() => Promise.resolve({ items: [{ kind: 'task', id: SEARCH_HIT.id, label: 'Task', hint: SEARCH_HIT.ref }] }));
    const getConversation = vi.fn<ApiCore['getConversation']>(() => Promise.reject(new DomainFailure(notFound('conversation'))));
    const listConversations = vi.fn<ApiCore['listConversations']>(() => Promise.reject(new DomainFailure(forbidden())));
    const { app } = createTestApp({ core: { rateChatMessage, unrateChatMessage, listChatContextOptions, getConversation, listConversations } });
    const rating = `${BASE}/conversations/${CONVERSATION_ID}/messages/${messageId}/rating`;
    const rate = () => app.request(rating, { method: 'PUT', headers: { ...JSON_HEADERS, 'Idempotency-Key': 'a' }, body: JSON.stringify({ rating: 'up' }) });
    expect((await rate()).status).toBe(200);
    expect((await rate()).headers.get('Idempotency-Replayed')).toBe('true');
    const unrate = () => app.request(rating, { method: 'DELETE', headers: { ...BEARER, 'Idempotency-Key': 'b' } });
    expect((await unrate()).headers.get('Idempotency-Replayed')).toBe('true');
    expect((await unrate()).headers.get('Idempotency-Replayed')).toBeNull();

    const options = await app.request(`${BASE}/context-options?q=rel&kind=task&limit=5`, { headers: BEARER });
    expect(options.status).toBe(200);
    expect(listChatContextOptions.mock.calls[0]?.[1]).toEqual({ q: 'rel', kind: 'task', limit: '5' });
    expect((await app.request(`${BASE}/context-options?kind=meeting`, { headers: BEARER })).status).toBe(422);

    const missing = await app.request(`${BASE}/conversations/${CONVERSATION_ID}`, { headers: BEARER });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'conversation' });
    expect((await app.request(`${BASE}/conversations`, { headers: BEARER })).status).toBe(403);
  });
});

describe('[api:chat-routes] sending over SSE', () => {
  it('[api:chat-routes] responds with text/event-stream with start, tool, delta and done, and writes the end with the parts', async () => {
    const turn = startedTurn();
    const { core, finished, budget } = turnCore(turn);
    const { app, logs } = createTestApp({ core });
    const response = await app.request(...send(question()));
    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(SSE_HEADERS)) expect(response.headers.get(name)).toBe(value);
    const { events, names: frameNames } = await readSse(response);
    expect(names(events)[0]).toBe('start');
    expect(names(events).at(-1)).toBe('done');
    expect(frameNames).toEqual(names(events));
    expect(events).toContainEqual({ type: 'tool', call: { id: 'fake-call-1', kind: 'search', label: `Searched tasks and docs for "${QUESTION}"`, status: 'running', resultCount: null } });
    expect(events.filter((event) => event.type === 'delta').length).toBeGreaterThan(0);
    const start = events[0];
    if (start?.type !== 'start') throw new Error('no start');
    expect(start).toMatchObject({ conversationId: CONVERSATION_ID, assistantMessageId: turn.assistantMessageId, provider: 'fake', model: 'fake-chat' });
    const done = events.at(-1);
    if (done?.type !== 'done') throw new Error('no done');
    expect(done.message).toMatchObject({ status: 'done', modelName: 'Test reply', citations: [{ n: 1, ref: SEARCH_HIT.ref, excerpt: 'passage', revision: 3 }] });
    expect(finished[0]).toMatchObject({ status: 'done', errorCode: null });
    expect(finished[0]?.usageId).not.toBeNull();
    expect(budget).toEqual({ reserved: 1, settled: 1, released: 0 });
    expect(logs.text()).not.toContain(QUESTION);

    const spans = tracing.spans().filter((span) => span.name.startsWith('chat.'));
    expect(spans.map((span) => span.name).sort()).toEqual(['chat.answer', 'chat.tool']);
    for (const span of spans) for (const attribute of Object.keys(span.attributes)) expect(ALLOWED_ATTRIBUTES.has(attribute)).toBe(true);
    expect(spans.find((span) => span.name === 'chat.answer')?.attributes).toMatchObject({ 'chat.outcome': 'done', 'chat.step_count': 2, 'chat.citation_count': 1 });
    expect(spans.find((span) => span.name === 'chat.tool')?.attributes).toMatchObject({ 'chat.tool_name': 'search', 'chat.result_count': 1 });
  });

  it('[api:chat-routes] refuses before the stream in JSON: a model outside the catalog or an embedding model, an unavailable provider, an invalid body and the core', async () => {
    const { app } = createTestApp({ core: turnCore(startedTurn()).core });
    const refused = async (body: unknown) => {
      const response = await app.request(...send(body));
      expect(response.headers.get('Content-Type')).toContain('application/json');
      return { status: response.status, error: await errorOf(response) };
    };
    expect(await refused(question({ provider: 'anthropic', model: 'claude-sonnet-5-5' }))).toMatchObject({ status: 422, error: { details: { issues: [{ path: ['model'], code: 'model_not_available' }] } } });
    expect(await refused(question({ model: 'fake-embedding' }))).toMatchObject({ status: 422, error: { details: { issues: [{ path: ['model'], code: 'model_not_available' }] } } });
    expect((await refused(question({ extra: true }))).status).toBe(422);
    expect((await refused(question({ text: '' }))).status).toBe(422);

    const auto = createTestApp({ core: turnCore(startedTurn()).core, ai: createAiRuntime({ env: readAiEnv({}) }) });
    const unavailable = await auto.app.request(...send(question({ provider: 'anthropic', model: 'claude-sonnet-5-5' })));
    expect(await errorOf(unavailable)).toMatchObject({ details: { issues: [{ path: ['provider'], code: 'provider_unavailable' }] } });

    const policy = createTestApp({ core: turnCore(startedTurn(), { startChatTurn: () => Promise.reject(new DomainFailure(conflict('ai_policy_local_only'))) }).core });
    const conflictResponse = await policy.app.request(...send(question()));
    expect(conflictResponse.status).toBe(409);
    expect((await errorOf(conflictResponse)).details).toEqual({ reason: 'ai_policy_local_only' });
  });

  it('[ai:opus-blocked] the chat refuses Opus before the stream with `model_not_available`, even with the Claude key, writing nothing', async () => {
    const { core, budget } = turnCore(startedTurn());
    const { app } = createTestApp({ core, ai: createAiRuntime({ env: readAiEnv({ ANTHROPIC_API_KEY: `key-${randomUUID()}` }) }) });

    const response = await app.request(...send(question({ provider: 'anthropic', model: 'claude-opus-5-5' })));

    expect(response.status).toBe(422);
    expect(await errorOf(response)).toMatchObject({ details: { issues: [{ path: ['model'], code: 'model_not_available' }] } });
    expect(budget).toEqual({ reserved: 0, settled: 0, released: 0 });
  });

  it('[ai:model-outside-catalog] a conversation whose model is retired, blocked or unknown comes back with no selection (the chat falls back to the default); the old answer of a retired or blocked model keeps its name', async () => {
    const read = async (selection: { provider: 'anthropic' | 'openai' | 'google' | 'fake'; model: string }) => {
      const getConversation = vi.fn<ApiCore['getConversation']>(() =>
        Promise.resolve({ id: CONVERSATION_ID, title: 'Planning', selection, messages: [userMessage(), assistant(selection)], earlierCursor: null }),
      );
      const { app } = createTestApp({ core: { getConversation } });
      return ChatConversationOutput.parse(await (await app.request(`${BASE}/conversations/${CONVERSATION_ID}`, { headers: BEARER })).json());
    };

    const history = [
      [{ provider: 'anthropic', model: 'claude-opus-5-5' }, 'Claude Opus 5.5'],
      [{ provider: 'openai', model: 'gpt-6.1-sol' }, 'GPT-6.1 Sol'],
      [{ provider: 'openai', model: 'gpt-6-astra' }, 'GPT-6 Astra'],
      [{ provider: 'google', model: 'gemini-3.8-flash' }, 'Gemini 3.8 Flash'],
      [{ provider: 'openai', model: 'does-not-exist' }, undefined],
    ] as const;
    for (const [selection, modelName] of history) {
      const conversation = await read(selection);
      expect(conversation.selection).toBeNull();
      expect(conversation.messages[1]?.modelName).toBe(modelName);
    }
    expect((await read({ provider: 'fake', model: 'fake-chat' })).selection).toEqual({ provider: 'fake', model: 'fake-chat' });
  });

  it('[api:chat-routes] the repeat re-emits start and the stored end, without calling the model, for each outcome', async () => {
    const replayOf = async (answer: ChatMessageOutput, overrides: Partial<ApiCore> = {}) => {
      const { core, budget } = turnCore({ kind: 'replay', conversationId: CONVERSATION_ID, userMessage: userMessage(), answer }, overrides);
      const { app } = createTestApp({ core });
      const { events } = await readSse(await app.request(...retry({ answerId: answer.id, provider: 'fake', model: 'fake-chat' })));
      expect(budget.reserved).toBe(0);
      expect(names(events)).toEqual(['start', events.at(-1)?.type]);
      return events.at(-1);
    };
    expect(await replayOf(assistant())).toMatchObject({ type: 'done', message: { modelName: 'Test reply' } });
    expect(await replayOf(assistant({ status: 'stopped' }))).toMatchObject({ type: 'done' });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'provider_auth' }))).toMatchObject({ type: 'failed', failure: { kind: 'provider', provider: 'fake', code: 'provider_auth' } });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'ai_policy_local_only' }))).toMatchObject({ failure: { kind: 'policy' } });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'internal' }))).toMatchObject({ failure: { kind: 'internal' } });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'interrupted' }))).toMatchObject({ failure: { kind: 'interrupted' } });
    expect(await replayOf(assistant({ status: 'streaming' }))).toMatchObject({ failure: { kind: 'interrupted' } });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'ai_daily_limit' }))).toMatchObject({
      failure: { kind: 'limit', reason: 'ai_daily_limit', provider: 'fake', limitMicros: TEST_AI.base.provider('fake')?.limitMicros, resetsAt: USAGE.resetsAt },
    });
    const withBudget = { getAiUsage: () => Promise.resolve({ ...USAGE, budgets: [{ provider: 'fake' as const, day: '2026-11-19', limitMicros: 7, spentMicros: 7, reservedMicros: 0, calls: 1, inFlight: 0, maxInFlight: 2 }] }) };
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'ai_too_many_calls' }), withBudget)).toMatchObject({ failure: { kind: 'limit', reason: 'ai_too_many_calls', limitMicros: 7 } });
    expect(await replayOf(assistant({ status: 'failed', errorCode: 'ai_daily_limit', provider: 'ollama', model: 'gemma4' }))).toMatchObject({ failure: { kind: 'limit', provider: 'ollama', limitMicros: 0 } });
  });

  it('[api:chat-routes] after start, the limit, the policy, the unexpected refusal and the provider failure come out as failed', async () => {
    const failedWith = async (overrides: Partial<ApiCore>, ai: AiRuntime | AiRuntimeResolver = TEST_AI) => {
      const { core, finished } = turnCore(startedTurn(), overrides);
      const { app, logs } = createTestApp({ core, ai });
      const { events } = await readSse(await app.request(...send(question())));
      expect(names(events)[0]).toBe('start');
      return { last: events.at(-1), finished: finished[0], logs: logs.text() };
    };
    const limit = await failedWith({ reserveAiCall: () => Promise.reject(new DomainFailure(conflict('ai_daily_limit'))) });
    expect(limit.last).toMatchObject({ type: 'failed', failure: { kind: 'limit', reason: 'ai_daily_limit', provider: 'fake' }, message: { status: 'failed', errorCode: 'ai_daily_limit' } });
    expect(limit.finished).toMatchObject({ status: 'failed', usageId: null, errorCode: 'ai_daily_limit' });
    const policy = await failedWith({ reserveAiCall: () => Promise.reject(new DomainFailure(conflict('ai_policy_local_only'))) });
    expect(policy.last).toMatchObject({ failure: { kind: 'policy' } });
    const odd = await failedWith({ reserveAiCall: () => Promise.reject(new Error('database down')) });
    expect(odd.last).toMatchObject({ failure: { kind: 'internal' }, message: { errorCode: 'internal' } });
    expect(odd.logs).toContain('chat reservation refused');
    const other = await failedWith({ reserveAiCall: () => Promise.reject(new DomainFailure(conflict('revision'))) });
    expect(other.last).toMatchObject({ failure: { kind: 'internal' } });

    const failing = scriptedAiRuntime(TEST_AI, [partsStep([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error('failure') }])]);
    const provider = await failedWith({}, failing);
    expect(provider.last).toMatchObject({ failure: { kind: 'provider', provider: 'fake', code: 'provider_error' }, message: { errorCode: 'provider_error' } });

    const settleBroken = await failedWith({ settleAiCall: () => Promise.reject(new Error('database down')) });
    expect(settleBroken.last).toMatchObject({ failure: { kind: 'internal' } });
    expect(settleBroken.finished).toMatchObject({ status: 'failed', errorCode: 'internal', usageId: null });
    expect(settleBroken.logs).toContain('chat answer failed');
  });

  it('[api:chat-routes] an end that fails to write closes the stream without done and leaves the line in the log', async () => {
    const { core } = turnCore(startedTurn(), { finishChatTurn: () => Promise.reject(new Error('database down')) });
    const { app, logs } = createTestApp({ core });
    const { events } = await readSse(await app.request(...send(question())));
    expect(names(events).includes('done')).toBe(false);
    expect(logs.text()).toContain('chat answer end not saved');
  });

  it('[api:chat-routes] the id still running is answer_in_progress; a new question for the previous one, which becomes stopped', async () => {
    const turn = startedTurn();
    const second = startedTurn();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValueOnce(second);
    const checkChatTurn = vi.fn<ApiCore['checkChatTurn']>(() => Promise.resolve('start'));
    const { core, finished } = turnCore(turn, { startChatTurn, checkChatTurn });
    const runtime = scriptedAiRuntime(TEST_AI, [
      hangingStep('First part'),
      partsStep([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'Second.' },
        { type: 'text-end', id: 't' },
        { type: 'finish', usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }, finishReason: { unified: 'stop', raw: 'stop' } },
      ]),
    ]);
    const { app } = createTestApp({ core, ai: runtime });
    const body = question({ messageId: turn.userMessage.id });
    const first = await app.request(...send(body));
    const reader = first.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    let seen = '';
    while (!seen.includes('First part')) {
      const chunk = await reader.read();
      seen += decode(chunk.value);
    }
    const busy = await app.request(...send(body));
    expect(busy.status).toBe(422);
    expect((await errorOf(busy)).details).toEqual({ issues: [{ path: ['messageId'], code: 'answer_in_progress' }] });
    const next = await app.request(...send(question()));
    let rest = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += decode(chunk.value);
    const firstEvents = parseSse(seen + rest).events;
    expect(firstEvents.at(-1)).toMatchObject({ type: 'done', message: { status: 'stopped', markdown: 'First part' } });
    expect(names((await readSse(next)).events).at(-1)).toBe('done');
    expect(finished.map((input) => input.status)).toEqual(['stopped', 'done']);
    expect(checkChatTurn).toHaveBeenCalledTimes(1);
    expect(checkChatTurn.mock.calls[0]?.[3]).toBe(turn.assistantMessageId);
  });

  it('[api:chat-stream-stop] two sends at the same time in the same conversation start one after the other, and the second stops the first', async () => {
    const turn = startedTurn();
    const second = startedTurn();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValueOnce(second);
    const checkChatTurn = vi.fn<ApiCore['checkChatTurn']>(() => Promise.resolve('start'));
    const { core, finished } = turnCore(turn, { startChatTurn, checkChatTurn });
    const runtime = scriptedAiRuntime(TEST_AI, [slowStep('First part', 1000), slowStep('Second.', 1000)]);
    const { app } = createTestApp({ core, ai: runtime });
    const [first, next] = await Promise.all([app.request(...send(question())), app.request(...send(question()))]);
    const [firstEvents, nextEvents] = await Promise.all([readSse(first), readSse(next)]);
    expect(checkChatTurn).toHaveBeenCalledTimes(1);
    expect(checkChatTurn.mock.calls[0]?.[3]).toBe(turn.assistantMessageId);
    expect(firstEvents.events.at(-1)).toMatchObject({ type: 'done', message: { id: turn.assistantMessageId, status: 'stopped' } });
    expect(nextEvents.events.at(-1)).toMatchObject({ type: 'done', message: { id: second.assistantMessageId, status: 'done' } });
    expect(finished.map((input) => input.status)).toEqual(['stopped', 'done']);
  });

  it('[api:chat-stream-stop] the request refused by the check and the repeat of a stored turn do not stop the running answer', async () => {
    const turn = startedTurn();
    const old = { kind: 'replay', conversationId: CONVERSATION_ID, userMessage: userMessage(), answer: assistant({ id: randomUUID(), status: 'done' }) } as const;
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValueOnce(old);
    const checkChatTurn = vi
      .fn<ApiCore['checkChatTurn']>()
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['answerId'], code: 'nothing_to_retry' }])))
      .mockResolvedValueOnce('replay');
    const { core, finished } = turnCore(turn, { startChatTurn, checkChatTurn });
    const { app } = createTestApp({ core, ai: scriptedAiRuntime(TEST_AI, [hangingStep('Still running')]) });
    const response = await app.request(...send(question()));
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    let seen = '';
    while (!seen.includes('Still running')) seen += decode((await reader.read()).value);

    const refused = await app.request(...retry({ answerId: randomUUID(), provider: 'fake', model: 'fake-chat' }));
    expect(refused.status).toBe(422);
    expect((await errorOf(refused)).details).toEqual({ issues: [{ path: ['answerId'], code: 'nothing_to_retry' }] });
    const replayed = await readSse(await app.request(...send(question())));
    expect(replayed.events.at(-1)).toMatchObject({ type: 'done', message: { id: old.answer.id } });
    expect(finished).toEqual([]);
    expect(startChatTurn).toHaveBeenCalledTimes(2);
    await reader.cancel();
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
    expect(finished[0]).toMatchObject({ status: 'stopped' });
  });

  it('[api:chat-stream-stop] an answer that another process already closed ends with what is stored, without done', async () => {
    const turn = startedTurn();
    const { core } = turnCore(turn, {
      finishChatTurn: (_ctx, _conversationId, answerId) =>
        Promise.resolve({ changed: false, message: assistant({ id: answerId, status: 'failed', errorCode: 'interrupted', markdown: '' }) }),
    });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await app.request(...send(question())));
    expect(events.at(-1)).toMatchObject({ type: 'failed', failure: { kind: 'interrupted' }, message: { id: turn.assistantMessageId, status: 'failed' } });
  });

  it('[api:chat-routes] the client that closes the connection stops the answer, which writes stopped', async () => {
    const { core, finished, budget } = turnCore(startedTurn());
    const { app } = createTestApp({ core, ai: scriptedAiRuntime(TEST_AI, [hangingStep('Start')]) });
    const response = await app.request(...send(question()));
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    let seen = '';
    while (!seen.includes('Start')) seen += decode((await reader.read()).value);
    await reader.cancel();
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
    expect(finished[0]).toMatchObject({ status: 'stopped', usageId: null });
    expect(budget.released).toBe(1);
  });
});

describe('[api:chat-client-leaves-in-queue] the client that leaves while the request waits in the conversation queue', () => {
  const replyStep = (text: string) =>
    partsStep([
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: text },
      { type: 'text-end', id: 't' },
      { type: 'finish', usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }, finishReason: { unified: 'stop', raw: 'stop' } },
    ]);

  async function startedReader(response: Response, until: string) {
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('no body');
    let seen = '';
    while (!seen.includes(until)) seen += decode((await reader.read()).value);
    return reader;
  }

  it('[api:chat-client-leaves-in-queue] aborted before its turn comes: 499 without checking or starting, and the running answer continues', async () => {
    const turn = startedTurn();
    const old = { kind: 'replay', conversationId: CONVERSATION_ID, userMessage: userMessage(), answer: assistant({ id: randomUUID(), status: 'done' }) } as const;
    const next = startedTurn();
    const conferenceGate = Promise.withResolvers<undefined>();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValueOnce(old).mockResolvedValueOnce(next);
    const checkChatTurn = vi
      .fn<ApiCore['checkChatTurn']>()
      .mockImplementationOnce(async () => {
        await conferenceGate.promise;
        return 'replay';
      })
      .mockResolvedValue('start');
    const resolveActor = vi.fn<ApiCore['resolveActor']>(() => Promise.resolve(ACTOR_ID));
    const { core, finished, budget } = turnCore(turn, { startChatTurn, checkChatTurn, resolveActor });
    const { runtime, prompts } = spyAiRuntime(scriptedAiRuntime(TEST_AI, [hangingStep('Still running'), replyStep('Continued.')]));
    const { app, logs } = createTestApp({ core, ai: runtime });
    const reader = await startedReader(await app.request(...send(question())), 'Still running');

    const replayed = app.request(...send(question()));
    await vi.waitFor(() => {
      expect(checkChatTurn).toHaveBeenCalledTimes(1);
    });
    const gone = new AbortController();
    const abandoned = app.request(...send(question(), CONVERSATION_ID, { signal: gone.signal }));
    await vi.waitFor(() => {
      expect(resolveActor).toHaveBeenCalledTimes(3);
    });
    gone.abort();
    conferenceGate.resolve(undefined);

    const response = await abandoned;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(logs.text()).not.toContain('response outside the contract');
    expect((await readSse(await replayed)).events.at(-1)).toMatchObject({ type: 'done', message: { id: old.answer.id } });
    expect(checkChatTurn).toHaveBeenCalledTimes(1);
    expect(startChatTurn).toHaveBeenCalledTimes(2);
    expect(prompts.get('fake')).toHaveLength(1);
    expect(budget.reserved).toBe(1);
    expect(finished).toEqual([]);

    await reader.cancel();
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
    const after = await readSse(await app.request(...send(question())));
    expect(after.events.at(-1)).toMatchObject({ type: 'done', message: { id: next.assistantMessageId, status: 'done', markdown: 'Continued.' } });
    expect(finished.map((input) => input.status)).toEqual(['stopped', 'done']);
  });

  it('[api:chat-client-leaves-in-queue] aborted during the check of the core: 499 without stopping the running answer', async () => {
    const turn = startedTurn();
    const conferenceGate = Promise.withResolvers<undefined>();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn);
    const checkChatTurn = vi.fn<ApiCore['checkChatTurn']>(async () => {
      await conferenceGate.promise;
      return 'start';
    });
    const { core, finished } = turnCore(turn, { startChatTurn, checkChatTurn });
    const { runtime, prompts } = spyAiRuntime(scriptedAiRuntime(TEST_AI, [hangingStep('Still running')]));
    const { app, logs } = createTestApp({ core, ai: runtime });
    const reader = await startedReader(await app.request(...send(question())), 'Still running');

    const gone = new AbortController();
    const abandoned = app.request(...send(question(), CONVERSATION_ID, { signal: gone.signal }));
    await vi.waitFor(() => {
      expect(checkChatTurn).toHaveBeenCalledTimes(1);
    });
    gone.abort();
    conferenceGate.resolve(undefined);

    const response = await abandoned;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(finished).toEqual([]);
    expect(startChatTurn).toHaveBeenCalledTimes(1);
    expect(prompts.get('fake')).toHaveLength(1);
    expect(logs.text()).not.toContain('response outside the contract');

    await reader.cancel();
    await vi.waitFor(() => {
      expect(finished.map((input) => input.status)).toEqual(['stopped']);
    });
  });

  it('[api:chat-client-leaves-in-queue] aborted while the previous answer was being stopped: 499 without starting the turn, and the previous answer ends stopped', async () => {
    const turn = startedTurn();
    const retried = startedTurn();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValueOnce(retried);
    const checkChatTurn = vi.fn<ApiCore['checkChatTurn']>(() => Promise.resolve('start'));
    const { core, finished, budget, finishing } = turnCore(turn, { startChatTurn, checkChatTurn });
    const { runtime, prompts } = spyAiRuntime(scriptedAiRuntime(TEST_AI, [hangingStep('First part'), replyStep('Continued.')]));
    const { app, logs } = createTestApp({ core, ai: runtime });
    const first = await app.request(...send(question()));
    const reader = await startedReader(first, 'First part');

    const release = Promise.withResolvers<undefined>();
    finishing.gate = release.promise.then(NO_RUN);
    const gone = new AbortController();
    const abandoned = app.request(...send(question(), CONVERSATION_ID, { signal: gone.signal }));
    await vi.waitFor(() => {
      expect(finishing.started).toBe(1);
    });
    gone.abort();
    release.resolve(undefined);

    const response = await abandoned;
    expect(response.status).toBe(499);
    expect(logs.text()).not.toContain('response outside the contract');
    const firstEnd = parseSse(await readRest(reader)).events.at(-1);
    expect(firstEnd).toMatchObject({ type: 'done', message: { status: 'stopped', markdown: 'First part' } });
    expect(startChatTurn).toHaveBeenCalledTimes(1);
    expect(prompts.get('fake')).toHaveLength(1);
    expect(budget.reserved).toBe(1);
    expect(finished.map((input) => input.status)).toEqual(['stopped']);

    finishing.gate = Promise.resolve();
    const after = await readSse(await app.request(...send(question())));
    expect(after.events.at(-1)).toMatchObject({ type: 'done', message: { id: retried.assistantMessageId, status: 'done' } });
    expect(startChatTurn).toHaveBeenCalledTimes(2);
  });

  it('[api:chat-client-leaves-in-queue] aborted while the core starts the turn: the answer ends stopped with no text, without calling the model or reserving', async () => {
    const turn = startedTurn();
    const startGate = Promise.withResolvers<undefined>();
    const startChatTurn = vi.fn<ApiCore['startChatTurn']>(async () => {
      await startGate.promise;
      return turn;
    });
    const { core, finished, budget } = turnCore(turn, { startChatTurn });
    const { runtime, prompts } = spyAiRuntime(TEST_AI);
    const { app } = createTestApp({ core, ai: runtime });
    const gone = new AbortController();
    const pending = app.request(...send(question(), CONVERSATION_ID, { signal: gone.signal }));
    await vi.waitFor(() => {
      expect(startChatTurn).toHaveBeenCalledTimes(1);
    });
    gone.abort();
    startGate.resolve(undefined);

    const { events } = await readSse(await pending);
    expect(events.at(-1)).toMatchObject({ type: 'done', message: { id: turn.assistantMessageId, status: 'stopped', markdown: '' } });
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ status: 'stopped', usageId: null });
    expect(prompts.get('fake')).toBeUndefined();
    expect(budget).toEqual({ reserved: 0, settled: 0, released: 0 });
  });
});

describe('[api:chat-routes] stream pieces', () => {
  it('[api:chat-routes] the ping goes out at each interval until the end, and the frame carries the event name and JSON', async () => {
    vi.useFakeTimers();
    let finish = (): void => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const response = sseResponse(
      async (sendEvent) => {
        await done;
        sendEvent({ type: 'delta', text: 'oi' });
      },
      { pingMs: 1000, onCancel: () => undefined },
    );
    await vi.advanceTimersByTimeAsync(2500);
    finish();
    await vi.advanceTimersByTimeAsync(10);
    vi.useRealTimers();
    const text = await response.text();
    expect(text).toBe(': ping\n\n: ping\n\nevent: delta\ndata: {"type":"delta","text":"oi"}\n\n');
  });

  it('[api:chat-routes] the registry stops only the answer of the same author, and the old answer does not delete the new one', async () => {
    const runs = new ChatRuns();
    expect(runs.runningAnswer('c', 'person-a')).toBeNull();
    const a = runs.register('c', 'person-a', ['p1', 'm1']);
    expect(runs.runningAnswer('c', 'person-a')).toBe('m1');
    expect(runs.runningAnswer('c', 'person-b')).toBeNull();
    expect(runs.running('c', 'person-a', 'm1')).toBe(true);
    expect(runs.running('c', 'person-b', 'm1')).toBe(false);
    await runs.takeOver('c', 'person-b');
    expect(a.controller.signal.aborted).toBe(false);
    const b = runs.register('c', 'person-a', ['p2', 'm2']);
    a.release();
    expect(runs.running('c', 'person-a', 'm2')).toBe(true);
    b.release();
    expect(runs.running('c', 'person-a', 'm2')).toBe(false);
    await runs.takeOver('c', 'person-a');
    NO_RUN();
  });

  it('[api:chat-routes] the stored parts and the model name', () => {
    const parts = answerParts({
      status: 'done',
      text: 'Oi [1]',
      toolCalls: [{ id: 'c', kind: 'search', label: 'Searched tasks and docs', status: 'done', resultCount: 1 }],
      sources: [],
      citations: [],
      tasks: [],
      unsupported: 0,
      localOnly: true,
      proposal: null,
      edits: [],
      usageId: null,
      stepCount: 1,
      failure: null,
    });
    expect(parts.map((part) => part.type)).toEqual(['tool_call', 'text', 'citations', 'tasks', 'claims', 'privacy']);
    expect(withModelName(userMessage()).modelName).toBeUndefined();
  });

  it('[api:chat-routes] the tools port reads through the core with "Local only" hidden from the cloud and counts the result', async () => {
    const calls: unknown[] = [];
    const record = <T>(name: string, value: T) =>
      (...args: unknown[]) => {
        calls.push([name, ...args.slice(1)]);
        return Promise.resolve(value);
      };
    const core = createTestApp({
      core: {
        search: record('search', SEARCH_PAGE),
        describeChatSources: record('describe', [SOURCE]),
        readChatSource: record('read', null),
        listChatTasks: record('list', [SOURCE, SOURCE]),
        expandChatContext: record('context', [SOURCE]),
      },
    }).deps.core;
    const context = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID };
    const port = chatToolPort({ core, context, hideLocalOnly: true, question: QUESTION, userId: USER.id, here: null, conversationId: randomUUID(), answerId: randomUUID(), onEdit: () => undefined, onDocAction: () => undefined, onStructureAction: () => undefined, onDocEdit: () => undefined });
    expect(await port.search('deadline')).toEqual([SOURCE]);
    expect(await port.readItem('TASK-1')).toBeNull();
    expect(await port.listTasks({ listId: randomUUID() })).toHaveLength(2);
    expect(await port.getContext('TASK-1', 2)).toEqual([SOURCE]);
    expect(calls[0]).toEqual(['search', { q: 'deadline', limit: 10 }, { roots: [{ kind: 'workspace' }], hideLocalOnly: true }]);
    expect(calls[1]).toEqual(['describe', [SEARCH_HIT.ref], { hideLocalOnly: true }]);
    expect(calls[2]).toEqual(['read', 'TASK-1', { hideLocalOnly: true, query: QUESTION }]);
    const counts = tracing.spans().filter((span) => span.name === 'chat.tool').map((span) => [span.attributes['chat.tool_name'], span.attributes['chat.result_count']]);
    expect(counts).toEqual([
      ['search', 1],
      ['read_item', 0],
      ['list_tasks', 2],
      ['get_context', 1],
    ]);
    const single = chatToolPort({ core: { ...core, readChatSource: () => Promise.resolve(SOURCE) }, context, hideLocalOnly: false, question: QUESTION, userId: USER.id, here: null, conversationId: randomUUID(), answerId: randomUUID(), onEdit: () => undefined, onDocAction: () => undefined, onStructureAction: () => undefined, onDocEdit: () => undefined });
    expect(await single.readItem('TASK-1')).toEqual(SOURCE);
    expect(tracing.spans().filter((span) => span.name === 'chat.tool').at(-1)?.attributes['chat.result_count']).toBe(1);
  });

  it('[api:chat-routes] the OpenAPI includes the chat routes, the text/event-stream stream and the refusals', () => {
    const document = createOpenApiDocument();
    const paths = Object.keys(document.paths ?? {}).filter((path) => path.includes('/chat/'));
    expect(paths.sort()).toEqual([
      '/workspaces/{workspaceId}/chat/context-options',
      '/workspaces/{workspaceId}/chat/conversations',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/export',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/discard',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/retry',
      '/workspaces/{workspaceId}/chat/conversations/{conversationId}/usage',
      '/workspaces/{workspaceId}/chat/messages',
    ]);
    const first = document.paths?.['/workspaces/{workspaceId}/chat/messages']?.post;
    expect(Object.keys(first?.responses ?? {})).toEqual(expect.arrayContaining(['200', '401', '403', '404', '409', '422', '499']));
    expect(JSON.stringify(first?.responses?.['200'])).toContain('text/event-stream');
    expect(first?.parameters?.some((parameter) => 'name' in parameter && parameter.name === 'idempotency-key')).toBe(false);
    const sendOperation = document.paths?.['/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages']?.post;
    expect(Object.keys(sendOperation?.responses ?? {})).toEqual(expect.arrayContaining(['200', '401', '403', '404', '409', '422']));
    expect(JSON.stringify(sendOperation?.responses?.['200'])).toContain('text/event-stream');
    expect(sendOperation?.parameters?.some((parameter) => 'name' in parameter && parameter.name === 'idempotency-key')).toBe(false);
  });
});

describe('[api:chat-first-question] the first question creates the conversation', () => {
  const NEW_ID = randomUUID();
  const sendFirst = (body: unknown, init: RequestInit = {}): [string, RequestInit] => [`${BASE}/messages`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), ...init }];
  const firstTurn = () => startedTurn({ conversationId: NEW_ID });

  it('[api:chat-first-question] validates the body, passes it to the core with the provider type, and the start carries the id of the new conversation', async () => {
    const turn = firstTurn();
    const startFirstChatTurn = vi.fn<ApiCore['startFirstChatTurn']>(() => Promise.resolve(turn));
    const { core, finished } = turnCore(turn, { startFirstChatTurn });
    const { app } = createTestApp({ core });
    const body = question({ messageId: turn.userMessage.id });
    const response = await app.request(...sendFirst(body));
    expect(response.status).toBe(200);
    for (const [name, value] of Object.entries(SSE_HEADERS)) expect(response.headers.get(name)).toBe(value);
    const { events } = await readSse(response);
    expect(events[0]).toMatchObject({ type: 'start', conversationId: NEW_ID, assistantMessageId: turn.assistantMessageId, provider: 'fake', model: 'fake-chat' });
    expect(names(events).at(-1)).toBe('done');
    expect(startFirstChatTurn.mock.calls[0]?.[1]).toEqual({ ...body, providerKind: 'cloud' });
    expect(finished.map((input) => input.status)).toEqual(['done']);
    await readSse(await app.request(...sendFirst(question({ provider: 'fake_local', model: 'fake-local-chat' }))));
    expect(startFirstChatTurn.mock.calls.at(-1)?.[1]).toMatchObject({ provider: 'fake_local', providerKind: 'local' });
    const calls = startFirstChatTurn.mock.calls.length;
    expect((await app.request(...sendFirst(question({ extra: true })))).status).toBe(422);
    expect((await app.request(...sendFirst(question({ text: ' ' })))).status).toBe(422);
    expect(startFirstChatTurn).toHaveBeenCalledTimes(calls);
  });

  it('[api:chat-first-question] the refusals come out in JSON before the stream and never register an answer', async () => {
    const refusals: [Error, number, unknown][] = [
      [new DomainFailure(conflict('ai_policy_local_only')), 409, { reason: 'ai_policy_local_only' }],
      [new DomainFailure(validation([{ path: ['context', 0], code: 'context_not_found' }])), 422, { issues: [{ path: ['context', 0], code: 'context_not_found' }] }],
      [new DomainFailure(validation([{ path: ['messageId'], code: 'message_id_taken' }])), 422, { issues: [{ path: ['messageId'], code: 'message_id_taken' }] }],
      [new DomainFailure(forbidden()), 403, undefined],
    ];
    for (const [error, status, details] of refusals) {
      const { core, finished, budget } = turnCore(firstTurn(), { startFirstChatTurn: () => Promise.reject(error) });
      const { app } = createTestApp({ core });
      const body = question();
      const response = await app.request(...sendFirst(body));
      expect(response.status).toBe(status);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      if (details !== undefined) expect((await errorOf(response)).details).toEqual(details);
      expect(finished).toEqual([]);
      expect(budget.reserved).toBe(0);
    }
    const startFirstChatTurn = vi.fn<ApiCore['startFirstChatTurn']>(() => Promise.resolve(firstTurn()));
    const { app } = createTestApp({ core: turnCore(firstTurn(), { startFirstChatTurn }).core });
    expect(await errorOf(await app.request(...sendFirst(question({ model: 'fake-embedding' }))))).toMatchObject({ details: { issues: [{ path: ['model'], code: 'model_not_available' }] } });
    const auto = createTestApp({ core: turnCore(firstTurn(), { startFirstChatTurn }).core, ai: createAiRuntime({ env: readAiEnv({}) }) });
    const unavailable = await auto.app.request(...sendFirst(question({ provider: 'anthropic', model: 'claude-sonnet-5-5' })));
    expect(await errorOf(unavailable)).toMatchObject({ details: { issues: [{ path: ['provider'], code: 'provider_unavailable' }] } });
    expect(startFirstChatTurn).not.toHaveBeenCalled();
  });

  it('[api:chat-first-question] the repeat re-emits the stored one; with the answer still running it is answer_in_progress', async () => {
    const turn = firstTurn();
    const replay = { kind: 'replay' as const, conversationId: NEW_ID, userMessage: turn.userMessage, answer: assistant({ id: turn.assistantMessageId, status: 'streaming' }) };
    const startFirstChatTurn = vi.fn<ApiCore['startFirstChatTurn']>().mockResolvedValueOnce(turn).mockResolvedValue(replay);
    const { core, finished } = turnCore(turn, { startFirstChatTurn });
    const { runtime, prompts } = spyAiRuntime(scriptedAiRuntime(TEST_AI, [hangingStep('First part')]));
    const { app } = createTestApp({ core, ai: runtime });
    const body = question({ messageId: turn.userMessage.id });
    const reader = (await app.request(...sendFirst(body))).body?.getReader();
    if (reader === undefined) throw new Error('no body');
    let seen = '';
    while (!seen.includes('First part')) seen += decode((await reader.read()).value);
    const busy = await app.request(...sendFirst(body));
    expect(busy.status).toBe(422);
    expect((await errorOf(busy)).details).toEqual({ issues: [{ path: ['messageId'], code: 'answer_in_progress' }] });
    await reader.cancel();
    await vi.waitFor(() => {
      expect(finished.map((input) => input.status)).toEqual(['stopped']);
    });
    startFirstChatTurn.mockResolvedValue({ ...replay, answer: assistant({ id: turn.assistantMessageId, status: 'stopped', markdown: 'First part' }) });
    const { events } = await readSse(await app.request(...sendFirst(body)));
    expect(events).toMatchObject([
      { type: 'start', conversationId: NEW_ID, assistantMessageId: turn.assistantMessageId },
      { type: 'done', message: { status: 'stopped', markdown: 'First part' } },
    ]);
    expect(prompts.get('fake')).toHaveLength(1);
  });

  it('[api:chat-first-question] the client that left before the core gets 499; the repeat of the same id waits for the previous one and different ids do not', async () => {
    const turn = firstTurn();
    const gate = Promise.withResolvers<undefined>();
    const other = startedTurn({ conversationId: randomUUID() });
    const startFirstChatTurn = vi.fn<ApiCore['startFirstChatTurn']>(async (_ctx, input) => {
      if (input.messageId !== turn.userMessage.id) return other;
      await gate.promise;
      return turn;
    });
    const { core, finished } = turnCore(turn, { startFirstChatTurn });
    const { app } = createTestApp({ core });
    const body = question({ messageId: turn.userMessage.id });
    const holding = app.request(...sendFirst(body));
    await vi.waitFor(() => {
      expect(startFirstChatTurn).toHaveBeenCalledTimes(1);
    });
    const independent = await readSse(await app.request(...sendFirst(question())));
    expect(independent.events[0]).toMatchObject({ type: 'start', conversationId: other.conversationId });
    const gone = new AbortController();
    const abandoned = app.request(...sendFirst(body, { signal: gone.signal }));
    gone.abort();
    gate.resolve(undefined);
    const response = await abandoned;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(startFirstChatTurn).toHaveBeenCalledTimes(2);
    const { events } = await readSse(await holding);
    expect(events[0]).toMatchObject({ type: 'start', conversationId: NEW_ID });
    expect(finished.map((input) => input.status).sort()).toEqual(['done', 'done']);
  });
});

describe('[api:chat-proposal-routes] accepting and discarding the task proposal', () => {
  const MESSAGE_ID = randomUUID();
  const PROPOSAL_ID = randomUUID();
  const LIST_ID = randomUUID();
  const proposalUrl = (action: 'accept' | 'discard', proposalId: string = PROPOSAL_ID) => `${BASE}/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/proposals/${proposalId}/${action}`;
  const accepted = { proposalId: PROPOSAL_ID, outcome: { state: 'accepted' as const, listId: LIST_ID, tasks: [{ id: randomUUID(), ref: 'TASK-7', title: 'Review the contract' }] } };
  const discarded = { proposalId: PROPOSAL_ID, outcome: { state: 'discarded' as const, listId: null, tasks: [] } };
  const accept = (app: ReturnType<typeof createTestApp>['app'], body: unknown = { listId: LIST_ID, taskIndexes: [1, 0] }, headers: Record<string, string> = { ...JSON_HEADERS, 'Idempotency-Key': 'accept' }) =>
    app.request(proposalUrl('accept'), { method: 'POST', headers, body: JSON.stringify(body) });
  const discard = (app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string> = { ...BEARER, 'Idempotency-Key': 'discard' }) => app.request(proposalUrl('discard'), { method: 'POST', headers });

  it('[api:chat-proposal-routes] accept and discard respond 200 with the outcome and pass the ids, the body and the key to the core; the repeat is marked Idempotency-Replayed', async () => {
    const acceptChatProposal = vi.fn<ApiCore['acceptChatProposal']>().mockResolvedValueOnce({ response: accepted, replayed: false }).mockResolvedValueOnce({ response: accepted, replayed: true });
    const discardChatProposal = vi.fn<ApiCore['discardChatProposal']>().mockResolvedValueOnce({ response: discarded, replayed: true }).mockResolvedValueOnce({ response: discarded, replayed: false });
    const { app } = createTestApp({ core: { acceptChatProposal, discardChatProposal } });

    const first = await accept(app);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(accepted);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(acceptChatProposal.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, PROPOSAL_ID, { listId: LIST_ID, taskIndexes: [1, 0] }, 'accept']);
    expect((await accept(app)).headers.get('Idempotency-Replayed')).toBe('true');

    const gone = await discard(app);
    expect(gone.status).toBe(200);
    expect(await gone.json()).toEqual(discarded);
    expect(gone.headers.get('Idempotency-Replayed')).toBe('true');
    expect(discardChatProposal.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, PROPOSAL_ID, 'discard']);
    expect((await discard(app)).headers.get('Idempotency-Replayed')).toBeNull();
  });

  it('[api:chat-proposal-routes] 401 without a session, 403 for an agent, 404 for a nonexistent proposal and 422 proposal_decided, without calling the core for what the API refuses', async () => {
    const acceptChatProposal = vi
      .fn<ApiCore['acceptChatProposal']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('chat_message')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['proposalId'], code: 'proposal_decided' }])));
    const discardChatProposal = vi
      .fn<ApiCore['discardChatProposal']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('chat_message')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['proposalId'], code: 'proposal_decided' }])));
    const { app } = createTestApp({ core: { acceptChatProposal, discardChatProposal } });

    const body = { listId: LIST_ID, taskIndexes: [0] };
    expect((await accept(app, body, { 'Content-Type': 'application/json', Origin: ORIGIN, 'Idempotency-Key': 'a' })).status).toBe(401);
    expect((await discard(app, { Origin: ORIGIN, 'Idempotency-Key': 'd' })).status).toBe(401);
    expect((await accept(app, body, { 'Content-Type': 'application/json', Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'a' })).status).toBe(401);
    expect((await discard(app, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'd' })).status).toBe(401);
    for (const send of [() => accept(app), () => discard(app)]) {
      expect((await send()).status).toBe(403);
      const missing = await send();
      expect(missing.status).toBe(404);
      expect((await errorOf(missing)).details).toEqual({ resource: 'chat_message' });
      const decided = await send();
      expect(decided.status).toBe(422);
      expect((await errorOf(decided)).details).toEqual({ issues: [{ path: ['proposalId'], code: 'proposal_decided' }] });
    }

    expect((await accept(app, { listId: LIST_ID, taskIndexes: [] })).status).toBe(422);
    expect((await accept(app, { listId: LIST_ID, taskIndexes: [0, 0] })).status).toBe(422);
    expect((await accept(app, { listId: LIST_ID, taskIndexes: [0], titles: [] })).status).toBe(422);
    expect((await app.request(proposalUrl('discard', 'p-1'), { method: 'POST', headers: { ...BEARER, 'Idempotency-Key': 'x' } })).status).toBe(422);
    expect((await discard(app, BEARER)).status).toBe(422);
    expect(acceptChatProposal).toHaveBeenCalledTimes(3);
    expect(discardChatProposal).toHaveBeenCalledTimes(3);
  });

  it('[api:chat-proposal-routes] the proposal goes into the stored parts and the tool port reads the list through the core, without hiding the "Local only" spaces', async () => {
    const proposal = { proposalId: PROPOSAL_ID, listId: null, tasks: [{ title: 'One item', description: null, dueDate: null, priority: null, files: [] }], replaces: null };
    const parts = answerParts({ status: 'done', text: 'Proposed', toolCalls: [], sources: [], citations: [], tasks: [], unsupported: 0, localOnly: false, proposal, edits: [], usageId: null, stepCount: 2, failure: null });
    expect(parts.at(-1)).toEqual({ type: 'task_proposal', ...proposal });

    const chatProposalList = vi.fn<ApiCore['chatProposalList']>(() => Promise.resolve({ localOnly: true }));
    const core = createTestApp({ core: { chatProposalList } }).deps.core;
    const port = chatToolPort({ core, context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID }, hideLocalOnly: true, question: QUESTION, userId: USER.id, here: null, conversationId: randomUUID(), answerId: randomUUID(), onEdit: () => undefined, onDocAction: () => undefined, onStructureAction: () => undefined, onDocEdit: () => undefined });
    expect(await port.proposalList(LIST_ID)).toEqual({ localOnly: true });
    expect(chatProposalList.mock.calls[0]?.slice(1)).toEqual([LIST_ID]);
  });

  it('[api:chat-proposal-files] the tool port reads the proposal files with the "Local only" rule of the model and the earlier proposal only in this conversation', async () => {
    const conversationId = randomUUID();
    const file = { fileId: randomUUID(), ref: 'FILE-3' as const, name: 'contract.pdf' };
    const chatProposalFiles = vi.fn<ApiCore['chatProposalFiles']>(() => Promise.resolve([file]));
    const chatProposalStatus = vi.fn<ApiCore['chatProposalStatus']>(() => Promise.resolve(null));
    const core = createTestApp({ core: { chatProposalFiles, chatProposalStatus } }).deps.core;
    const port = chatToolPort({ core, context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID }, hideLocalOnly: true, question: QUESTION, userId: USER.id, here: null, conversationId, answerId: randomUUID(), onEdit: () => undefined, onDocAction: () => undefined, onStructureAction: () => undefined, onDocEdit: () => undefined });
    expect(await port.proposalFiles(['FILE-3', 'FILE-4'])).toEqual([file]);
    expect(chatProposalFiles.mock.calls[0]?.slice(1)).toEqual([['FILE-3', 'FILE-4'], { hideLocalOnly: true }]);
    expect(await port.proposalStatus(PROPOSAL_ID)).toBeNull();
    expect(chatProposalStatus.mock.calls[0]?.slice(1)).toEqual([conversationId, PROPOSAL_ID]);
  });

  it('[api:chat-attach] tool port forwards attachFile and translates domain refusals', async () => {
    const fileId = randomUUID();
    const edit = {
      editId: randomUUID(),
      taskId: randomUUID(),
      ref: 'TASK-7',
      title: 'Read PDF',
      changes: [{ field: 'attachment' as const, label: 'Attachment', before: '—', after: 'FILE-1 contract.pdf' }],
      state: 'applied' as const,
    };
    const applyChatTaskAttach = vi
      .fn<ApiCore['applyChatTaskAttach']>()
      .mockResolvedValueOnce({ kind: 'applied', edit })
      .mockResolvedValueOnce({ kind: 'already_attached', ref: 'TASK-7', fileRef: 'FILE-1' })
      .mockRejectedValueOnce(new DomainFailure(notFound('task')))
      .mockRejectedValueOnce(new DomainFailure(notFound('file')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['ref'], code: 'task_archived' }])))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')))
      .mockRejectedValueOnce(new Error('unexpected failure'));
    const core = createTestApp({ core: { applyChatTaskAttach } }).deps.core;
    const onEdit = vi.fn();
    const port = chatToolPort({
      core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: QUESTION,
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit,
      onDocAction: () => undefined,
      onStructureAction: () => undefined,
      onDocEdit: () => undefined,
    });

    expect(await port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 1)).toEqual({ kind: 'applied', edit });
    expect(onEdit).toHaveBeenCalledWith(1, edit);
    expect(await port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 2)).toEqual({ kind: 'already_attached' });
    expect(await port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 3)).toEqual({ kind: 'task_not_found' });
    expect(await port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 4)).toEqual({ kind: 'file_not_found' });
    expect(await port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 5)).toEqual({ kind: 'archived' });
    await expect(port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 6)).rejects.toBeInstanceOf(DomainFailure);
    await expect(port.attachFile({ ref: 'TASK-7', fileRef: 'FILE-1' }, 7)).rejects.toThrow('unexpected failure');
    expect(fileId).toBeDefined();
  });

  it('[api:chat-link-doc] tool port forwards link_doc and unlink_doc with the cloud flag and the order, and translates the results and the domain refusals', async () => {
    const edit = {
      editId: randomUUID(),
      taskId: randomUUID(),
      ref: 'TASK-7',
      title: 'Read PDF',
      changes: [{ field: 'docLink' as const, label: 'Doc linked', before: '—', after: 'DOC-3 · Plan' }],
      state: 'applied' as const,
    };
    const refusals = [
      new DomainFailure(forbidden(BRAIN_ABILITY_OFF)),
      new DomainFailure(notFound('task')),
      new DomainFailure(notFound('doc')),
      new DomainFailure(validation([{ path: ['ref'], code: 'task_archived' }])),
      new DomainFailure(validation([{ path: ['docRef'], code: 'doc_archived' }])),
      new DomainFailure(validation([{ path: ['docId'], code: 'links_limit' }])),
    ];
    const applyChatDocLink = vi
      .fn<ApiCore['applyChatDocLink']>()
      .mockResolvedValueOnce({ kind: 'applied', edit })
      .mockResolvedValueOnce({ kind: 'already_linked', ref: 'TASK-7', docRef: 'DOC-3' })
      .mockRejectedValueOnce(refusals[0])
      .mockRejectedValueOnce(refusals[1])
      .mockRejectedValueOnce(refusals[2])
      .mockRejectedValueOnce(refusals[3])
      .mockRejectedValueOnce(refusals[4])
      .mockRejectedValueOnce(refusals[5])
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['x'], code: 'other' }])));
    const applyChatDocUnlink = vi
      .fn<ApiCore['applyChatDocUnlink']>()
      .mockResolvedValueOnce({ kind: 'applied', edit })
      .mockResolvedValueOnce({ kind: 'not_linked', ref: 'TASK-7', docRef: 'DOC-3' })
      .mockRejectedValueOnce(new Error('unexpected failure'));
    const core = createTestApp({ core: { applyChatDocLink, applyChatDocUnlink } }).deps.core;
    const onEdit = vi.fn();
    const port = chatToolPort({
      core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: QUESTION,
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit,
      onDocAction: () => undefined,
      onStructureAction: () => undefined,
      onDocEdit: () => undefined,
    });
    const input = { ref: 'TASK-7', docRef: 'DOC-3' } as const;

    expect(await port.linkDoc(input, 1)).toEqual({ kind: 'applied', edit });
    expect(onEdit).toHaveBeenCalledWith(1, edit);
    expect(applyChatDocLink.mock.calls[0]?.slice(1)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 }, input, { hideLocalOnly: true }]);
    expect(await port.linkDoc(input, 2)).toEqual({ kind: 'already_linked' });
    expect(await port.linkDoc(input, 3)).toEqual({ kind: 'ability_off' });
    expect(await port.linkDoc(input, 4)).toEqual({ kind: 'task_not_found' });
    expect(await port.linkDoc(input, 5)).toEqual({ kind: 'doc_not_found' });
    expect(await port.linkDoc(input, 6)).toEqual({ kind: 'task_archived' });
    expect(await port.linkDoc(input, 7)).toEqual({ kind: 'doc_archived' });
    expect(await port.linkDoc(input, 8)).toEqual({ kind: 'links_limit' });
    await expect(port.linkDoc(input, 9)).rejects.toBeInstanceOf(DomainFailure);
    await expect(port.linkDoc(input, 10)).rejects.toBeInstanceOf(DomainFailure);

    expect(await port.unlinkDoc(input, 1)).toEqual({ kind: 'applied', edit });
    expect(applyChatDocUnlink.mock.calls[0]?.slice(1)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 }, input, { hideLocalOnly: true }]);
    expect(await port.unlinkDoc(input, 2)).toEqual({ kind: 'not_linked' });
    await expect(port.unlinkDoc(input, 3)).rejects.toThrow('unexpected failure');
  });

  it('[api:chat-doc-edit] tool port forwards editDoc and translates doc outcomes and domain refusals', async () => {
    const operationId = DocOperationId.parse(randomUUID());
    const card = ChatDocEdit.parse({ editId: randomUUID(), docId: randomUUID(), ref: 'DOC-3', title: 'Notes', docState: 'active', edit: { status: 'pending' }, undo: null });
    const applyChatDocEdit = vi
      .fn<ApiCore['applyChatDocEdit']>()
      .mockResolvedValueOnce({ kind: 'queued', ref: 'DOC-3', title: 'Notes', operationId, edit: card })
      .mockResolvedValueOnce({ kind: 'unchanged', ref: 'DOC-3', title: 'Notes' })
      .mockResolvedValueOnce({ kind: 'text_not_found', ref: 'DOC-3' })
      .mockResolvedValueOnce({ kind: 'ambiguous_match', ref: 'DOC-3' })
      .mockResolvedValueOnce({ kind: 'too_big', ref: 'DOC-3' })
      .mockResolvedValueOnce({ kind: 'rewrite_too_long', ref: 'DOC-3' })
      .mockRejectedValueOnce(new DomainFailure(notFound('doc')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['ref'], code: 'doc_archived' }])))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')))
      .mockRejectedValueOnce(new Error('unexpected failure'));
    const core = createTestApp({ core: { applyChatDocEdit } }).deps.core;
    const onEdit = vi.fn();
    const onDocEdit = vi.fn();
    const port = chatToolPort({
      core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: QUESTION,
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit,
      onDocAction: () => undefined,
      onStructureAction: () => undefined,
      onDocEdit,
    });
    const input = { ref: 'DOC-3', edits: [{ oldText: 'old', newText: 'new' }] };

    expect(await port.editDoc(input, 1)).toEqual({ kind: 'applied', ref: 'DOC-3', title: 'Notes' });
    expect(onEdit).not.toHaveBeenCalled();
    expect(onDocEdit).toHaveBeenCalledExactlyOnceWith(1, card);
    expect(await port.editDoc(input, 2)).toEqual({ kind: 'no_change' });
    expect(await port.editDoc(input, 3)).toEqual({ kind: 'text_not_found' });
    expect(await port.editDoc(input, 4)).toEqual({ kind: 'ambiguous_match' });
    expect(await port.editDoc(input, 5)).toEqual({ kind: 'too_big' });
    expect(await port.editDoc(input, 6)).toEqual({ kind: 'rewrite_too_long' });
    expect(await port.editDoc(input, 7)).toEqual({ kind: 'not_found' });
    expect(await port.editDoc(input, 8)).toEqual({ kind: 'archived' });
    expect(onDocEdit).toHaveBeenCalledOnce();
    await expect(port.editDoc(input, 9)).rejects.toBeInstanceOf(DomainFailure);
    await expect(port.editDoc(input, 10)).rejects.toThrow('unexpected failure');
  });
});
