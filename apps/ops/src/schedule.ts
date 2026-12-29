const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const BACKUP_INTERVAL_MS = 24 * HOUR_MS;
export const RETRY_AFTER_FAILURE_MS = 10 * MINUTE_MS;
export const RESTORE_DRILL_INTERVAL_MS = 30 * DAY_MS;
export const RESTORE_DRILL_RETRY_MS = 6 * HOUR_MS;

export interface RunHistory {
  readonly lastOkAt: Date | null;
  readonly lastFinished: { readonly failed: boolean; readonly finishedAt: Date } | null;
}

export interface ScheduleState {
  readonly backup: RunHistory;
  readonly restoreDrill: RunHistory;
}

export type TickAction = { readonly kind: 'backup' } | { readonly kind: 'restore_drill' };

function isDue(history: RunHistory, intervalMs: number, retryMs: number, now: Date): boolean {
  const due = history.lastOkAt === null || now.getTime() - history.lastOkAt.getTime() >= intervalMs;
  const retryTooSoon = history.lastFinished !== null && history.lastFinished.failed && now.getTime() - history.lastFinished.finishedAt.getTime() < retryMs;
  return due && !retryTooSoon;
}

export function decideTickActions(state: ScheduleState, now: Date): readonly TickAction[] {
  if (isDue(state.backup, BACKUP_INTERVAL_MS, RETRY_AFTER_FAILURE_MS, now)) return [{ kind: 'backup' }];
  if (state.backup.lastOkAt !== null && isDue(state.restoreDrill, RESTORE_DRILL_INTERVAL_MS, RESTORE_DRILL_RETRY_MS, now)) return [{ kind: 'restore_drill' }];
  return [];
}
