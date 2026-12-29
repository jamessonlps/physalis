import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';
import type { MetricAttributes } from '@physalis/telemetry';

export interface GuardedMetricLabels {
  readonly operation: 'chat' | 'embeddings';
  readonly provider: string;
  readonly model: string;
  readonly feature: string;
}

function labelsOf(labels: GuardedMetricLabels): MetricAttributes {
  return {
    [METRIC_ATTRIBUTES.genAiOperationName]: labels.operation,
    [METRIC_ATTRIBUTES.genAiProviderName]: labels.provider,
    [METRIC_ATTRIBUTES.genAiRequestModel]: labels.model,
    [METRIC_ATTRIBUTES.feature]: labels.feature,
  };
}

export function recordAiSpend(labels: GuardedMetricLabels, spend: { readonly inputTokens: number; readonly outputTokens: number; readonly costMicros: number }): void {
  const base = labelsOf(labels);
  meter().record(METRIC_NAMES.genAiTokenUsage, spend.inputTokens, { ...base, [METRIC_ATTRIBUTES.genAiTokenType]: 'input' });
  if (labels.operation === 'chat') meter().record(METRIC_NAMES.genAiTokenUsage, spend.outputTokens, { ...base, [METRIC_ATTRIBUTES.genAiTokenType]: 'output' });
  meter().add(METRIC_NAMES.aiCost, spend.costMicros, {
    [METRIC_ATTRIBUTES.genAiProviderName]: labels.provider,
    [METRIC_ATTRIBUTES.genAiRequestModel]: labels.model,
    [METRIC_ATTRIBUTES.feature]: labels.feature,
  });
}

export function recordAiDuration(labels: GuardedMetricLabels, seconds: number, errorType?: string): void {
  meter().record(METRIC_NAMES.genAiOperationDuration, seconds, { ...labelsOf(labels), [METRIC_ATTRIBUTES.errorType]: errorType });
}
