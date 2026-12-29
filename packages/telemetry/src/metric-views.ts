import { createAllowListAttributesProcessor } from '@opentelemetry/sdk-metrics';
import type { ViewOptions } from '@opentelemetry/sdk-metrics';
import { ALLOWED_METRIC_ATTRIBUTES } from './metric-attributes.ts';

export function metricViews(): ViewOptions[] {
  return [{ instrumentName: '*', attributesProcessors: [createAllowListAttributesProcessor([...ALLOWED_METRIC_ATTRIBUTES])] }];
}
