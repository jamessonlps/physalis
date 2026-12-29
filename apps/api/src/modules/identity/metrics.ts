import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';

export function recordLogin(method: 'password' | 'google', outcome: 'ok' | 'failed' | 'limited'): void {
  meter().add(METRIC_NAMES.authLogins, 1, { [METRIC_ATTRIBUTES.authMethod]: method, [METRIC_ATTRIBUTES.outcome]: outcome });
}
