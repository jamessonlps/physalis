import { parseBackupFileName, type BackupFileName } from '@physalis/backup';

export function latestCompleteBackup(names: readonly string[]): BackupFileName | null {
  const present = new Set(names);
  let latest: BackupFileName | null = null;
  for (const name of present) {
    const parsed = parseBackupFileName(name);
    if (parsed === undefined || !present.has(parsed.manifestName)) continue;
    if (latest === null || isNewer(parsed, latest)) latest = parsed;
  }
  return latest;
}

function isNewer(candidate: BackupFileName, current: BackupFileName): boolean {
  const difference = candidate.createdAt.getTime() - current.createdAt.getTime();
  return difference > 0 || (difference === 0 && candidate.fileName > current.fileName);
}

export function requestedBackup(names: readonly string[], fileName: string): BackupFileName | null {
  const parsed = parseBackupFileName(fileName);
  if (parsed === undefined || !names.includes(fileName) || !names.includes(parsed.manifestName)) return null;
  return parsed;
}
