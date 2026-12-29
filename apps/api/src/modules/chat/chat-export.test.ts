import { ChatUsageOutput, ErrorResponse, forbidden, notFound, validation } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { BEARER, createTestApp, MCP_TOKEN_TEXT, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { chatModelLabel, chatModelName, chatProviderKind } from './export.ts';

const CONVERSATION_ID = randomUUID();
const BASE = `/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}`;
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;
const MARKDOWN = '# Café of the month\n\nStarted on 21/11/2026 · 1 question\n';

function exported(overrides: Partial<Awaited<ReturnType<ApiCore['exportChatConversation']>>> = {}) {
  return { markdown: MARKDOWN, fileName: 'cafe-of-the-month-2026-11-21.md', displayName: 'Café of the month-2026-11-21.md', ...overrides };
}

describe('export the conversation', () => {
  it('[api:chat-export] returns the Markdown as an attachment, with the safe name, the filename* with the original title and the format requested from the core', async () => {
    const exportChatConversation = vi.fn<ApiCore['exportChatConversation']>(() => Promise.resolve(exported()));
    const { app } = createTestApp({ core: { exportChatConversation } });

    const response = await app.request(`${BASE}/export?format=md`, { headers: BEARER });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('Content-Disposition')).toBe(`attachment; filename="cafe-of-the-month-2026-11-21.md"; filename*=UTF-8''Caf%C3%A9%20of%20the%20month-2026-11-21.md`);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toBe(MARKDOWN);

    const [, conversationId, input, options] = exportChatConversation.mock.calls[0] ?? [];
    expect([conversationId, input]).toEqual([CONVERSATION_ID, { format: 'md' }]);
    expect(options?.modelLabel?.('anthropic', 'claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
  });

  it('[api:chat-export] a title with quotes, a slash and a line break does not reach the filename; the filename* encodes it whole', async () => {
    const hostile = 'a"b\\c/d\r\nSet-Cookie: x=1';
    const exportChatConversation = vi.fn<ApiCore['exportChatConversation']>(() => Promise.resolve(exported({ fileName: 'a-b-c-d-set-cookie-x-1-2026-11-21.md', displayName: `${hostile}-2026-11-21.md` })));
    const { app } = createTestApp({ core: { exportChatConversation } });
    const response = await app.request(`${BASE}/export?format=md`, { headers: BEARER });
    const disposition = response.headers.get('Content-Disposition') ?? '';
    expect(disposition).toBe(`attachment; filename="a-b-c-d-set-cookie-x-1-2026-11-21.md"; filename*=UTF-8''a%22b%5Cc%2Fd%0D%0ASet-Cookie%3A%20x%3D1-2026-11-21.md`);
    expect(disposition).not.toMatch(/[\r\n]/);
    expect(response.headers.get('Set-Cookie')).toBeNull();
  });

  it('[api:chat-export] another format, a missing format and a conversation that is not a uuid get 422 without calling the core', async () => {
    const exportChatConversation = vi.fn<ApiCore['exportChatConversation']>();
    const { app } = createTestApp({ core: { exportChatConversation } });
    for (const query of ['?format=pdf', '?format=json', '?format=', '']) {
      const response = await app.request(`${BASE}/export${query}`, { headers: BEARER });
      expect(response.status, query).toBe(422);
      expect(response.headers.get('Content-Disposition')).toBeNull();
    }
    expect((await app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/not-a-uuid/export?format=md`, { headers: BEARER })).status).toBe(422);
    expect(exportChatConversation).not.toHaveBeenCalled();
  });

  it('[api:chat-export] 401 without a session and with the MCP token, 403 for an agent and 404 for the conversation of another person, with no Markdown body', async () => {
    const exportChatConversation = vi
      .fn<ApiCore['exportChatConversation']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('conversation')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['format'], code: 'invalid_value' }])));
    const { app } = createTestApp({ core: { exportChatConversation } });
    const url = `${BASE}/export?format=md`;

    expect((await app.request(url, { headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await app.request(url, { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } })).status).toBe(401);
    expect(exportChatConversation).not.toHaveBeenCalled();

    const agent = await app.request(url, { headers: BEARER });
    expect(agent.status).toBe(403);
    expect(agent.headers.get('Content-Disposition')).toBeNull();
    const other = await app.request(url, { headers: BEARER });
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    expect((await app.request(url, { headers: BEARER })).status).toBe(422);
  });

  it('[api:chat-export] the provider and model name: from the catalog (retired and blocked models included), without repeating the provider, and the id when it is not listed there', () => {
    expect(chatModelLabel('anthropic', 'claude-haiku-5-5')).toBe('Claude Haiku 5.5');
    expect(chatModelLabel('openai', 'gpt-6.2-sol')).toBe('OpenAI GPT-6.2 Sol');
    expect(chatModelLabel('google', 'gemini-3.8-flash')).toBe('Gemini 3.8 Flash');
    expect(chatModelLabel('openai', 'gpt-6-astra')).toBe('OpenAI GPT-6 Astra');
    expect(chatModelLabel('anthropic', 'claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(chatModelLabel('ollama', 'model-new')).toBe('Ollama model-new');
    expect(chatModelLabel('unknown', 'x')).toBe('unknown x');
  });
});

describe('the usage of the conversation', () => {
  const usage = ChatUsageOutput.parse({
    byModel: [
      { provider: 'openai', providerKind: 'cloud', model: 'gpt-6.2-sol', modelName: 'GPT-6.2 Sol', calls: 2, inputTokens: 1200, outputTokens: 300, costMicros: 5400 },
      { provider: 'ollama', providerKind: 'local', model: 'gemma4', modelName: 'Gemma 4', calls: 1, inputTokens: 70, outputTokens: 7, costMicros: 0 },
    ],
    total: { calls: 3, inputTokens: 1270, outputTokens: 307, costMicros: 5400 },
  });

  it('[api:chat-usage] returns the usage per provider and model, in the order of the core, and the total; the provider type and the model name come from the catalog', async () => {
    const getChatUsage = vi.fn<ApiCore['getChatUsage']>(() => Promise.resolve(usage));
    const { app } = createTestApp({ core: { getChatUsage } });

    const response = await app.request(`${BASE}/usage`, { headers: BEARER });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    const body = ChatUsageOutput.parse(await response.json());
    expect(body).toEqual(usage);
    expect(body.byModel.map((entry) => entry.costMicros)).toEqual([5400, 0]);
    expect(body.total).toEqual({ calls: 3, inputTokens: 1270, outputTokens: 307, costMicros: 5400 });

    const [, conversationId, catalog] = getChatUsage.mock.calls[0] ?? [];
    expect(conversationId).toBe(CONVERSATION_ID);
    expect(['anthropic', 'openai', 'google', 'ollama', 'fake', 'fake_local', 'other'].map((provider) => catalog?.providerKind(provider))).toEqual(['cloud', 'cloud', 'cloud', 'local', 'cloud', 'local', 'cloud']);
    expect(chatProviderKind('ollama')).toBe('local');
    expect(catalog?.modelName('google', 'gemini-3.8-flash')).toBe('Gemini 3.8 Flash');
    expect([chatModelName('anthropic', 'claude-opus-5-5'), chatModelName('google', 'gemini-4-hydrogen'), chatModelName('openai', 'does-not-exist')]).toEqual([
      'Claude Opus 5.5',
      'Gemini 4 Hydrogen',
      'does-not-exist',
    ]);
  });

  it('[api:chat-usage] a conversation with no answer gives an empty list and a zero total', async () => {
    const empty = { byModel: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } };
    const { app } = createTestApp({ core: { getChatUsage: () => Promise.resolve(empty) } });
    const response = await app.request(`${BASE}/usage`, { headers: BEARER });
    expect(await response.json()).toEqual(empty);
  });

  it('[api:chat-usage] 401 without a session and with the MCP token, 403 for an agent, 404 for the conversation of another person and 422 for an invalid id', async () => {
    const getChatUsage = vi.fn<ApiCore['getChatUsage']>().mockRejectedValueOnce(new DomainFailure(forbidden())).mockRejectedValueOnce(new DomainFailure(notFound('conversation')));
    const { app } = createTestApp({ core: { getChatUsage } });
    expect((await app.request(`${BASE}/usage`, { headers: { Origin: ORIGIN } })).status).toBe(401);
    expect((await app.request(`${BASE}/usage`, { headers: { Authorization: `Bearer ${MCP_TOKEN_TEXT}` } })).status).toBe(401);
    expect(getChatUsage).not.toHaveBeenCalled();
    expect((await app.request(`${BASE}/usage`, { headers: BEARER })).status).toBe(403);
    const other = await app.request(`${BASE}/usage`, { headers: BEARER });
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    expect((await app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/x/usage`, { headers: BEARER })).status).toBe(422);
    expect(getChatUsage).toHaveBeenCalledTimes(2);
  });
});
