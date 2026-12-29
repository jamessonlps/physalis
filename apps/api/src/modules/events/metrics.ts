import { METRIC_NAMES, meter } from '@physalis/telemetry';

export function recordEventStream(delta: 1 | -1): void {
  meter().add(METRIC_NAMES.eventsStreams, delta);
}
