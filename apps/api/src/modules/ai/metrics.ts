import type { AiRuntime } from '@physalis/ai';
import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';
import type { MetricRegistration } from '@physalis/telemetry';

export function registerAiBudgetLimit(runtime: AiRuntime): MetricRegistration {
  return meter().observe(METRIC_NAMES.aiBudgetLimit, () =>
    runtime.providers.map((provider) => ({
      value: provider.limitMicros,
      attributes: { [METRIC_ATTRIBUTES.budgetPeriod]: 'day', [METRIC_ATTRIBUTES.genAiProviderName]: provider.id },
    })),
  );
}
