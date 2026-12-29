import type { BackupErrorCode } from '@physalis/contracts';
import { EXIT_BUSY } from '../backup-now/command.ts';
import { drillObjectsText } from '../objects/messages.ts';

export type RestoreDrillOutcome =
  | { readonly status: 'ok'; readonly fileName: string; readonly tasksOpened: number; readonly tasksTotal: number; readonly objectsOpened: number; readonly objectsTotal: number }
  | { readonly status: 'failed'; readonly errorCode: BackupErrorCode }
  | { readonly status: 'busy' };

export interface RestoreDrillPorts {
  runRestoreDrill(): Promise<RestoreDrillOutcome>;
  print(text: string): void;
  printError(text: string): void;
}

const count = new Intl.NumberFormat('en-US');

export async function runRestoreDrillNow(ports: RestoreDrillPorts): Promise<number> {
  const outcome = await ports.runRestoreDrill();
  if (outcome.status === 'busy') {
    ports.printError('Busy: a backup or another restore is in progress. No restore was made.\n');
    return EXIT_BUSY;
  }
  if (outcome.status === 'failed') {
    ports.printError(`The restore drill failed (${outcome.errorCode}). The temporary database was deleted.\n`);
    return 1;
  }
  ports.print(`Restore drill complete: ${outcome.fileName}. Tasks opened: ${count.format(outcome.tasksOpened)} of ${count.format(outcome.tasksTotal)}. ${drillObjectsText(outcome.objectsOpened, outcome.objectsTotal)}\n`);
  return 0;
}
