import type { AiRuntime, AiRuntimeResolver } from '@physalis/ai';
import { ChatMessageOutput, ChatSource, conflict, type SearchPage } from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type Core, type StartedChatTurn } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { partsStep, readSse, scriptedAiRuntime } from '../../../test-kit/chat-kit.ts';
import { chatAnswerOutcome } from '../../modules/chat/metrics.ts';
import { createEventsApp } from '../../../test-kit/events-kit.ts';
import { BEARER, createTestApp, jsonInit, movableClock, ORIGIN, SEARCH_HIT, TEST_AI, TOKEN, USER, WORKSPACE_ID, WORKSPACES } from '../../../test-kit/fake-core.ts';

const installed = installMetrics();
afterAll(async () => {
  await installed.dispose();
});
beforeEach(() => {
  installed.reset();
});

const NOW = '2026-11-19T12:00:00.000Z';
const QUESTION = 'Which tasks are due this week?';
const CONVERSATION_ID = randomUUID();
const JSON_HEADERS = { 'Content-Type': 'application/json', ...BEARER };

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
const PAGE: SearchPage = { items: [{ ...SEARCH_HIT, kind: 'task', matched: ['lexical'] }], nextCursor: null, degraded: false, layers: ['lexical'] };

function turn(): StartedChatTurn {
  const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: QUESTION, createdAt: NOW, context: [], feedback: null });
  return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: randomUUID(), question: QUESTION, history: [], contextSources: [] };
}

function chatCore(overrides: Partial<ApiCore> = {}): Partial<ApiCore> {
  return {
    startChatTurn: () => Promise.resolve(turn()),
    finishChatTurn: (_ctx, _conversationId, answerId, input) =>
      Promise.resolve({
        changed: true,
        message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null),
      }),
    search: () => Promise.resolve(PAGE),
    describeChatSources: () => Promise.resolve([SOURCE]),
    reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' }),
    settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
    getAiUsage: () => Promise.resolve({ day: '2026-11-19', resetsAt: '2026-11-20T03:00:00.000Z', budgets: [] }),
    ...overrides,
  };
}

async function answer(overrides: Partial<ApiCore> = {}, options: { provider?: string; model?: string; ai?: AiRuntime | AiRuntimeResolver } = {}) {
  const { app } = createTestApp({ core: chatCore(overrides), ...(options.ai === undefined ? {} : { ai: options.ai }) });
  const body = { messageId: randomUUID(), text: QUESTION, context: [], provider: options.provider ?? 'fake', model: options.model ?? 'fake-chat' };
  const response = await app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  return (await readSse(response)).events.at(-1)?.type;
}

describe('[api:metric-chat-and-mcp] the chat', () => {
  it('[api:metric-chat-and-mcp] a completed response counts done and the provider\'s type, and the turn\'s query counts the tool with ok', async () => {
    expect(await answer()).toBe('done');
    expect(await answer({}, { provider: 'fake_local', model: 'fake-local-chat' })).toBe('done');

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.chatAnswers)).toEqual([
      { attributes: { 'physalis.outcome': 'done', 'physalis.provider.kind': 'cloud' }, value: 1 },
      { attributes: { 'physalis.outcome': 'done', 'physalis.provider.kind': 'local' }, value: 1 },
    ]);
    expect(snapshot.points(METRIC_NAMES.chatToolCalls)).toEqual([{ attributes: { 'physalis.tool': 'search', 'physalis.outcome': 'ok' }, value: 2 }]);
  });

  it('[api:metric-chat-and-mcp] a query that fails counts the tool with error, and the response still ends', async () => {
    expect(await answer({ search: () => Promise.reject(new Error('database down')) })).toBe('done');

    expect((await installed.collect()).points(METRIC_NAMES.chatToolCalls)).toEqual([{ attributes: { 'physalis.tool': 'search', 'physalis.outcome': 'error' }, value: 1 }]);
  });

  it('[api:metric-chat-and-mcp] the day\'s limit refusal counts refused, the provider\'s failure counts failed, and nothing from the text becomes a label', async () => {
    expect(await answer({ reserveAiCall: () => Promise.reject(new DomainFailure(conflict('ai_daily_limit'))) })).toBe('failed');
    const failing = scriptedAiRuntime(TEST_AI, [partsStep([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error(QUESTION) }])]);
    expect(await answer({}, { ai: failing })).toBe('failed');
    expect(await answer({ reserveAiCall: () => Promise.reject(new DomainFailure(conflict('ai_policy_local_only'))) })).toBe('failed');

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.chatAnswers)).toEqual([
      { attributes: { 'physalis.outcome': 'refused', 'physalis.provider.kind': 'cloud' }, value: 2 },
      { attributes: { 'physalis.outcome': 'failed', 'physalis.provider.kind': 'cloud' }, value: 1 },
    ]);
    expect(chatAnswerOutcome({ status: 'stopped', failure: null })).toBe('stopped');
    expect(chatAnswerOutcome({ status: 'failed', failure: { kind: 'internal' } })).toBe('failed');
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.chatAnswers))).not.toContain(QUESTION);
  });
});

describe('[api:metric-chat-and-mcp] search', () => {
  it('[api:metric-chat-and-mcp] the search counts with degraded false, and with true when a semantic layer failed', async () => {
    const search = (page: SearchPage) => createTestApp({ core: { search: () => Promise.resolve(page) } }).app.request(`/workspaces/${WORKSPACE_ID}/search?q=contract`, { headers: BEARER });
    expect((await search(PAGE)).status).toBe(200);
    expect((await search(PAGE)).status).toBe(200);
    expect((await search({ ...PAGE, degraded: true, layers: ['lexical'] })).status).toBe(200);

    expect((await installed.collect()).points(METRIC_NAMES.searchRequests)).toEqual([
      { attributes: { 'physalis.search.degraded': false }, value: 2 },
      { attributes: { 'physalis.search.degraded': true }, value: 1 },
    ]);
  });
});

describe('[api:metric-chat-and-mcp] password login', () => {
  const RIGHT = 'correct-password-fictional';
  const login: Core['login'] = (input, now) =>
    Promise.resolve(input.password === RIGHT ? { session: { token: TOKEN, expiresAt: new Date(now.getTime() + 60_000) }, me: { user: USER, workspaces: WORKSPACES } } : null);

  it('[api:metric-chat-and-mcp] counts ok, failed and limited, with the email in no label', async () => {
    const { app } = createTestApp({ core: { login }, clock: movableClock(new Date('2026-11-09T12:00:00.000Z')) });
    const attempt = (password: string) => app.request('/auth/login', jsonInit({ email: 'dev@physalis.local', password }, { Origin: ORIGIN }));
    expect((await attempt(RIGHT)).status).toBe(200);
    for (let index = 0; index < 5; index += 1) expect((await attempt('wrong')).status).toBe(401);
    expect((await attempt('wrong')).status).toBe(429);

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.authLogins)).toEqual([
      { attributes: { 'physalis.auth.method': 'password', 'physalis.outcome': 'ok' }, value: 1 },
      { attributes: { 'physalis.auth.method': 'password', 'physalis.outcome': 'failed' }, value: 5 },
      { attributes: { 'physalis.auth.method': 'password', 'physalis.outcome': 'limited' }, value: 1 },
    ]);
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.authLogins))).not.toContain('physalis.local');
  });
});

describe('[api:metric-chat-and-mcp] real time and the spending cap', () => {
  it('[api:metric-chat-and-mcp] the stream that opens adds one and the one that closes takes one away, by the sum of the open ones', async () => {
    const { app, hub } = createEventsApp();
    const first = await app.request('/events', { headers: BEARER });
    const second = await app.request('/events', { headers: BEARER });
    expect(hub.streamCount()).toBe(2);
    expect((await installed.collect()).total(METRIC_NAMES.eventsStreams)).toBe(2);

    await first.body?.cancel();
    await second.body?.cancel();
    expect(hub.streamCount()).toBe(0);
    expect((await installed.collect()).total(METRIC_NAMES.eventsStreams)).toBe(0);
  });

  it('[api:metric-chat-and-mcp] the day\'s cap of each provider comes out as a gauge per provider and period', async () => {
    createTestApp();

    const points = (await installed.collect()).points(METRIC_NAMES.aiBudgetLimit);
    expect(points).toContainEqual({ attributes: { 'physalis.budget.period': 'day', 'gen_ai.provider.name': 'fake' }, value: 5_000_000 });
    expect(new Set(points.map((point) => point.attributes['physalis.budget.period']))).toEqual(new Set(['day']));
  });
});
