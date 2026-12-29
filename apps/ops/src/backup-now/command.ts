import { formatBytes } from '../format.ts';
import { backupObjectsText } from '../objects/messages.ts';
import type { BackupRunOutcome } from '../outcome.ts';

export const EXIT_BUSY = 3;

export interface BackupNowPorts {
  runBackup(): Promise<BackupRunOutcome>;
  print(text: string): void;
  printError(text: string): void;
}

export async function runBackupNow(ports: BackupNowPorts): Promise<number> {
  const outcome = await ports.runBackup();
  if (outcome.status === 'busy') {
    ports.printError('Busy: another backup is in progress. No backup was made.\n');
    return EXIT_BUSY;
  }
  if (outcome.status === 'failed') {
    ports.printError(`The backup failed (${outcome.errorCode}).\n`);
    return 1;
  }
  const objects = backupObjectsText(outcome.details);
  ports.print(`Backup complete: ${outcome.fileName} (${formatBytes(outcome.sizeBytes)}).\n${objects === '' ? '' : `${objects}\n`}`);
  return 0;
}
