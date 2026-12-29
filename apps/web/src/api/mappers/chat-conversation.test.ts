import { it, expect, describe } from 'vitest';
import type { ChatUsageOutput } from '@physalis/contracts';
import type { ChatProvider } from '@physalis/ui';

import { chatUsageOf } from './chat-conversation';

const USAGE: ChatUsageOutput = {
  byModel: [
    { provider: 'anthropic', providerKind: 'cloud', model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5', calls: 2, inputTokens: 12345, outputTokens: 678, costMicros: 5400 },
    { provider: 'ollama', providerKind: 'local', model: 'llama3.1', modelName: 'Llama 3.1', calls: 1, inputTokens: 70, outputTokens: 7, costMicros: 0 },
  ],
  total: { calls: 3, inputTokens: 12415, outputTokens: 685, costMicros: 5400 },
};

const PROVIDERS: ChatProvider[] = [
  { id: 'anthropic', name: 'Claude', kind: 'cloud', models: [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', description: '' }] },
  { id: 'ollama', name: 'Ollama', kind: 'local', models: [{ id: 'llama3.1', name: 'Llama 3.1', description: '' }] },
];

describe('[web-api:chat-usage-and-export] the conversation usage', () => {

  it('[web-api:chat-usage-and-export] the rows carry the provider name from the list and the model name from the server, in the server order, and the total goes as it came', () => {
    const usage = chatUsageOf(USAGE, PROVIDERS);
    expect(usage.rows).toEqual([
      { provider: 'anthropic', providerName: 'Claude', providerKind: 'cloud', model: 'claude-sonnet-5-5', modelName: 'Claude Sonnet 5.5', calls: 2, inputTokens: 12345, outputTokens: 678, costMicros: 5400 },
      { provider: 'ollama', providerName: 'Ollama', providerKind: 'local', model: 'llama3.1', modelName: 'Llama 3.1', calls: 1, inputTokens: 70, outputTokens: 7, costMicros: 0 },
    ]);
    expect(usage.total).toEqual(USAGE.total);
  });

  it('[web-api:chat-usage-and-export] a provider outside the list appears by its id, and a retired model keeps the name the server sent; without usage, the list is empty', () => {
    const [first] = USAGE.byModel;
    if (first === undefined) throw new Error('fixture without row');
    const gone = chatUsageOf({ byModel: [first], total: USAGE.total }, []);
    expect(gone.rows[0]).toMatchObject({ providerName: 'anthropic', modelName: 'Claude Sonnet 5.5' });
    const retiredRow = { ...first, provider: 'google' as const, model: 'gemini-3.8-flash', modelName: 'Gemini 3.8 Flash' };
    const retired = chatUsageOf({ byModel: [retiredRow], total: USAGE.total }, [{ id: 'google', name: 'Gemini', kind: 'cloud', models: [] }]);
    expect(retired.rows[0]).toMatchObject({ providerName: 'Gemini', model: 'gemini-3.8-flash', modelName: 'Gemini 3.8 Flash' });
    const none = { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 };
    expect(chatUsageOf({ byModel: [], total: none }, PROVIDERS)).toEqual({ rows: [], total: none });
  });
});
