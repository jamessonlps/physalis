import type { BackupKind } from '@physalis/contracts';
import { manifestNameOf, parseBackupFileName } from './names.ts';
import type { BackupFileName } from './names.ts';

export type RetentionLimits = Record<BackupKind, number>;

export const DEFAULT_RETENTION: RetentionLimits = { daily: 30, pre_migration: 10, manual: 10 };

export function selectBackupsToDelete(files: readonly string[], limits: RetentionLimits = DEFAULT_RETENTION): string[] {
  for (const limit of Object.values(limits)) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('the retention limit must be an integer of at least 1');
  }
  const byKind = new Map<BackupKind, BackupFileName[]>();
  for (const name of new Set(files)) {
    const parsed = parseBackupFileName(name);
    if (parsed === undefined) continue;
    byKind.set(parsed.kind, [...(byKind.get(parsed.kind) ?? []), parsed]);
  }
  const doomed: string[] = [];
  for (const [kind, backups] of byKind) {
    const newestFirst = backups.map((backup) => backup.fileName).sort().reverse();
    for (const fileName of newestFirst.slice(limits[kind])) doomed.push(fileName, manifestNameOf(fileName));
  }
  return doomed;
}
