import type { ChatMessageData, ChatProvider, ChatUsage, ChatUsageRow } from '@physalis/ui';

const INPUT_TOKENS_BASE = 420;
const OUTPUT_TOKENS_PER_CHAR = 0.3;
const MICROS_PER_TOKEN: Readonly<Record<string, number>> = { anthropic: 3, openai: 4, google: 2 };

export function mockChatUsage(messages: readonly ChatMessageData[], providers: readonly ChatProvider[]): ChatUsage {
  const rows = new Map<string, ChatUsageRow>();
  for (const message of messages) {
    if (message.role !== 'assistant' || (message.status !== 'done' && message.status !== 'stopped')) continue;
    const provider = providers.find((item) => item.models.some((model) => model.name === message.model));
    const model = provider?.models.find((item) => item.name === message.model);
    if (provider === undefined || model === undefined) continue;
    const outputTokens = Math.ceil(message.markdown.length * OUTPUT_TOKENS_PER_CHAR);
    const costMicros = provider.kind === 'local' ? 0 : (INPUT_TOKENS_BASE + outputTokens) * (MICROS_PER_TOKEN[provider.id] ?? 3);
    const key = `${provider.id}/${model.id}`;
    const row = rows.get(key) ?? {
      provider: provider.id,
      providerName: provider.name,
      providerKind: provider.kind,
      model: model.id,
      modelName: model.name,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      costMicros: 0,
    };
    rows.set(key, { ...row, calls: row.calls + 1, inputTokens: row.inputTokens + INPUT_TOKENS_BASE, outputTokens: row.outputTokens + outputTokens, costMicros: row.costMicros + costMicros });
  }
  const sorted = [...rows.values()].sort((a, b) => b.costMicros - a.costMicros || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const total = sorted.reduce(
    (sum, row) => ({ calls: sum.calls + row.calls, inputTokens: sum.inputTokens + row.inputTokens, outputTokens: sum.outputTokens + row.outputTokens, costMicros: sum.costMicros + row.costMicros }),
    { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 },
  );
  return { rows: sorted, total };
}
