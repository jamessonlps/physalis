import { describe, expect, it } from 'vitest';
import { chatUsageOf, type ChatUsageCatalog, type ChatUsageRow } from './chat-usage.ts';

const row = (provider: string, model: string, costMicros: number, extra: Partial<ChatUsageRow> = {}): ChatUsageRow => ({ provider, model, calls: 1, inputTokens: 100, outputTokens: 50, costMicros, ...extra });
const catalog: ChatUsageCatalog = { providerKind: (provider) => (provider === 'ollama' ? 'local' : 'cloud'), modelName: (provider, model) => `${provider}:${model}` };

describe('chatUsageOf', () => {
  it('[core:chat-usage-sum] sorts from the most expensive to the cheapest (tie broken by provider and model) and sums the total', () => {
    const usage = chatUsageOf([row('openai', 'b', 300), row('anthropic', 'z', 900, { calls: 2, inputTokens: 10, outputTokens: 5 }), row('openai', 'a', 300), row('ollama', 'gemma4', 0)], catalog);
    expect(usage.byModel.map((entry) => `${entry.provider}/${entry.model}`)).toEqual(['anthropic/z', 'openai/a', 'openai/b', 'ollama/gemma4']);
    expect(usage.byModel.map((entry) => entry.providerKind)).toEqual(['cloud', 'cloud', 'cloud', 'local']);
    expect(usage.byModel.map((entry) => entry.modelName)).toEqual(['anthropic:z', 'openai:a', 'openai:b', 'ollama:gemma4']);
    expect(usage.total).toEqual({ calls: 5, inputTokens: 310, outputTokens: 155, costMicros: 1500 });
  });

  it('[core:chat-usage-sum] the local provider comes out with zero cost, whatever value was stored, and outside the total', () => {
    const usage = chatUsageOf([row('ollama', 'gemma4', 777), row('openai', 'a', 5)], catalog);
    expect(usage.byModel.find((entry) => entry.provider === 'ollama')?.costMicros).toBe(0);
    expect(usage.total.costMicros).toBe(5);
  });

  it('[core:chat-usage-sum] with no rows, the list is empty and the total is zero', () => {
    expect(chatUsageOf([], catalog)).toEqual({ byModel: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } });
  });
});
