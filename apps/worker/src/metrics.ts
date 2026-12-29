import { errorTypeOf, QueueRuntimeError, type JobLog, type QueueDepth, type QueueRuntime } from '@physalis/core';
import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';
import type { MetricRegistration } from '@physalis/telemetry';

export interface QueueDepthSource {
  readonly depth: QueueRuntime['depth'];
}

export function registerQueueDepth(source: QueueDepthSource, log: JobLog): MetricRegistration {
  return meter().observe(METRIC_NAMES.queueDepth, async () => {
    let depths: readonly QueueDepth[];
    try {
      depths = await source.depth();
    } catch (error) {
      if (error instanceof QueueRuntimeError && error.code === 'not_started') return [];
      log.warn({ error_type: errorTypeOf(error) }, 'queue depth not collected');
      return [];
    }
    return depths.map((depth) => ({ value: depth.count, attributes: { [METRIC_ATTRIBUTES.queue]: depth.queue, [METRIC_ATTRIBUTES.queueState]: depth.state } }));
  });
}
