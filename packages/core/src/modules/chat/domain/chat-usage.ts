import type { AiProviderKind, ChatUsageTotal } from '@physalis/contracts';

export interface ChatUsageRow {
  readonly provider: string;
  readonly model: string;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costMicros: number;
}

export interface ChatUsageEntry extends ChatUsageRow {
  readonly providerKind: AiProviderKind;
  readonly modelName: string;
}

export interface ChatUsageCatalog {
  readonly providerKind: (provider: string) => AiProviderKind;
  readonly modelName: (provider: string, model: string) => string;
}

export function chatUsageOf(rows: readonly ChatUsageRow[], catalog: ChatUsageCatalog): { readonly byModel: ChatUsageEntry[]; readonly total: ChatUsageTotal } {
  const byModel = rows
    .map((row): ChatUsageEntry => {
      const providerKind = catalog.providerKind(row.provider);
      return { ...row, providerKind, modelName: catalog.modelName(row.provider, row.model), costMicros: providerKind === 'local' ? 0 : row.costMicros };
    })
    .sort((a, b) => b.costMicros - a.costMicros || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const total = byModel.reduce(
    (sum, row) => ({ calls: sum.calls + row.calls, inputTokens: sum.inputTokens + row.inputTokens, outputTokens: sum.outputTokens + row.outputTokens, costMicros: sum.costMicros + row.costMicros }),
    { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 },
  );
  return { byModel, total };
}
