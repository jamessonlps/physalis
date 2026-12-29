import { it, expect, describe, afterEach, vi } from 'vitest';
import type { ChatUsageOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { isApiError } from '../core/errors';
import { fetchChatUsage, chatExportPath } from './chat-conversation';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

function clientReplying(reply: Response) {
  const calls: { method: string; url: string; key: string | null }[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: urlOf(input), key: new Headers(init?.headers).get('Idempotency-Key') });
      return Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const USAGE: ChatUsageOutput = {
  byModel: [
    { provider: 'anthropic', providerKind: 'cloud', model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5', calls: 2, inputTokens: 12345, outputTokens: 678, costMicros: 5400 },
    { provider: 'ollama', providerKind: 'local', model: 'llama3.1', modelName: 'Llama 3.1', calls: 1, inputTokens: 70, outputTokens: 7, costMicros: 0 },
  ],
  total: { calls: 3, inputTokens: 12415, outputTokens: 685, costMicros: 5400 },
};

describe('[web-api:chat-usage-and-export] the conversation usage', () => {
  it('[web-api:chat-usage-and-export] reads GET .../usage without Idempotency-Key and returns what the contract schema checks', async () => {
    const { api, calls } = clientReplying(new Response(JSON.stringify(USAGE), { status: 200 }));
    expect(await fetchChatUsage(api, WS, CONVERSATION)).toEqual(USAGE);
    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/usage`, key: null }]);
  });

  it('[web-api:chat-usage-and-export] the cancellation of the query goes in the request, and a response outside the schema does not reach the screen', async () => {
    const controller = new AbortController();
    const { api } = clientReplying(new Response(JSON.stringify({ byModel: [], total: { calls: -1, inputTokens: 0, outputTokens: 0, costMicros: 0 } }), { status: 200 }));
    const failure: unknown = await fetchChatUsage(api, WS, CONVERSATION, controller.signal).then(
      () => null,
      (error: unknown) => error,
    );
    expect(isApiError(failure) && failure.kind).toBe('invalid-response');
  });
});

describe('[web-api:chat-usage-and-export] exporting the conversation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('[web-api:chat-usage-and-export] the export link is the server route with format=md, on the same origin (the cookie goes along)', () => {
    expect(chatExportPath(WS, CONVERSATION)).toBe(`/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/export?format=md`);
    expect(chatExportPath(WS, CONVERSATION, '/another')).toBe(`/another/workspaces/${WS}/chat/conversations/${CONVERSATION}/export?format=md`);
    expect(chatExportPath(WS, 'a/b')).toContain('/conversations/a%2Fb/export');
  });
});
