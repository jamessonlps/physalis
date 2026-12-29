import type { RunDetails } from '../outcome.ts';
import type { ProbeResult } from './probe.ts';

export interface RestoredDatabase {
  readonly tables: number;
  readonly rows: number;
  readonly migrationsApplied: number;
}

export function restoreDetails(restored: RestoredDatabase, durationMs: number): RunDetails {
  return { tables: restored.tables, rows: restored.rows, migrations_applied: restored.migrationsApplied, duration_ms: durationMs };
}

export function recoverDetails(restored: RestoredDatabase, durationMs: number, objects: { readonly restored: number; readonly missing: number }): RunDetails {
  return { ...restoreDetails(restored, durationMs), objects_restored: objects.restored, objects_missing: objects.missing };
}

export function restoreDrillDetails(input: {
  readonly orphansRemoved: number;
  readonly restored: RestoredDatabase;
  readonly probe: ProbeResult;
  readonly objects: { readonly inBackup: number; readonly opened: number };
  readonly durationMs: number;
}): RunDetails {
  const { probe } = input;
  return {
    ...restoreDetails(input.restored, input.durationMs),
    orphans_removed: input.orphansRemoved,
    users: probe.users,
    workspaces: probe.workspaces,
    lists: probe.lists,
    tasks_listed: probe.tasksListed,
    tasks_total: probe.tasksTotal,
    tasks_opened: probe.tasksOpened,
    activity_checked: probe.activityChecked,
    search_checked: probe.searchChecked,
    task_created: probe.taskCreated,
    objects_in_backup: input.objects.inBackup,
    objects_opened: input.objects.opened,
  };
}
