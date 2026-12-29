import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';

export function recordSearch(degraded: boolean): void {
  meter().add(METRIC_NAMES.searchRequests, 1, { [METRIC_ATTRIBUTES.searchDegraded]: degraded });
}
