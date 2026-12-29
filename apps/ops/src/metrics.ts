import type { BackupTrigger } from '@physalis/contracts';
import { METRIC_ATTRIBUTES, METRIC_NAMES, meter } from '@physalis/telemetry';
import type { MetricRegistration } from '@physalis/telemetry';
import type { BackupRunOutcome } from './outcome.ts';

let lastSuccessMs: number | null = null;

export function recordBackupRun(trigger: BackupTrigger, outcome: BackupRunOutcome, seconds: number, finishedAt: Date): void {
  if (outcome.status === 'busy') return;
  meter().add(METRIC_NAMES.backupRuns, 1, { [METRIC_ATTRIBUTES.trigger]: trigger, [METRIC_ATTRIBUTES.outcome]: outcome.status });
  meter().record(METRIC_NAMES.backupDuration, seconds, { [METRIC_ATTRIBUTES.trigger]: trigger });
  if (outcome.status === 'ok') {
    meter().set(METRIC_NAMES.backupSize, outcome.sizeBytes, { [METRIC_ATTRIBUTES.trigger]: trigger });
    lastSuccessMs = finishedAt.getTime();
  }
}

export function recordLastBackupSuccess(lastOkAt: Date | null): void {
  if (lastOkAt !== null) lastSuccessMs = Math.max(lastSuccessMs ?? 0, lastOkAt.getTime());
}

export function registerBackupLastSuccess(): MetricRegistration {
  return meter().observe(METRIC_NAMES.backupLastSuccess, () => (lastSuccessMs === null ? [] : [{ value: lastSuccessMs / 1000 }]));
}

export function resetBackupMetrics(): void {
  lastSuccessMs = null;
}
