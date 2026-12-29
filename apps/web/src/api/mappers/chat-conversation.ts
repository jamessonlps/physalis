import { ChatUsageOutput } from '@physalis/contracts';
import type { ChatProvider, ChatUsage } from '@physalis/ui';

export function chatUsageOf(output: ChatUsageOutput, providers: readonly ChatProvider[]): ChatUsage {
  return {
    rows: output.byModel.map((row) => {
      const provider = providers.find((item) => item.id === row.provider);
      return {
        provider: row.provider,
        providerName: provider?.name ?? row.provider,
        providerKind: row.providerKind,
        model: row.model,
        modelName: row.modelName,
        calls: row.calls,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        costMicros: row.costMicros,
      };
    }),
    total: { ...output.total },
  };
}
