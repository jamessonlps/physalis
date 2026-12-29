import { isBackupFolderPath, type BackupErrorCode } from '@physalis/contracts';
import { parseArgs } from 'node:util';
import { EXIT_BUSY } from '../backup-now/command.ts';
import { ConfigError } from '../errors.ts';
import { recoverObjectsLines } from '../objects/messages.ts';

export interface RecoverArgs {
  readonly fileName: string | null;
  readonly destination: 'folder' | 's3';
  readonly subfolder: string | null;
}

const USAGE = 'Usage: recover [--file <file name>] [--destination folder|s3] [--subfolder <path relative to the root>].';

export function parseRecoverArgs(argv: readonly string[]): RecoverArgs {
  let values: { file?: string | undefined; destination?: string | undefined; subfolder?: string | undefined; subpasta?: string | undefined };
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { file: { type: 'string' }, destination: { type: 'string' }, subfolder: { type: 'string' }, subpasta: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new ConfigError(USAGE);
  }
  if (values.subfolder !== undefined && values.subpasta !== undefined) {
    throw new ConfigError('Use only --subfolder: --subpasta is its old name, and both together are refused.');
  }
  const flag = values.subpasta === undefined ? '--subfolder' : '--subpasta';
  const destination = values.destination ?? 'folder';
  if (destination !== 'folder' && destination !== 's3') throw new ConfigError('The recovery destination is folder or s3.');
  const subfolder = values.subfolder ?? values.subpasta ?? null;
  if (subfolder !== null && destination !== 'folder') throw new ConfigError(`${flag} only applies to the folder destination.`);
  if (subfolder !== null && (subfolder === '' || !isBackupFolderPath(subfolder.normalize('NFC')))) {
    throw new ConfigError('The subfolder is a path relative to the backups root, with no .., and no slash at the start or at the end.');
  }
  return { fileName: values.file ?? null, destination, subfolder: subfolder === null ? null : subfolder.normalize('NFC') };
}

export type RecoverOutcome =
  | { readonly status: 'ok'; readonly fileName: string; readonly migrationsApplied: number; readonly objectsRestored: number; readonly objectsMissing: number }
  | { readonly status: 'failed'; readonly errorCode: BackupErrorCode; readonly database: RecoverDatabaseState }
  | { readonly status: 'busy' }
  | { readonly status: 'ambiguous'; readonly subfolders: readonly string[] };

export type RecoverDatabaseState = 'untouched' | 'recreated' | 'left_with_tables';

export interface RecoverPorts {
  runRecover(): Promise<RecoverOutcome>;
  print(text: string): void;
  printError(text: string): void;
}

function failureText(errorCode: BackupErrorCode, database: RecoverDatabaseState): string {
  if (database === 'recreated') return `The recovery failed (${errorCode}). The database was recreated empty; repeat the command.\n`;
  if (database === 'left_with_tables') {
    return `The recovery failed (${errorCode}). The database kept its tables and could not be recreated on its own; recreate it empty before repeating the command.\n`;
  }
  if (errorCode === 'database_not_empty') {
    return 'The target database already has tables (database_not_empty). The recovery only restores into an empty database; nothing was changed.\n';
  }
  return `The recovery failed (${errorCode}). The database was not changed.\n`;
}

export async function runRecoverNow(ports: RecoverPorts): Promise<number> {
  const outcome = await ports.runRecover();
  if (outcome.status === 'busy') {
    ports.printError('Busy: another process holds the backup lock on this database. Nothing was restored.\n');
    return EXIT_BUSY;
  }
  if (outcome.status === 'failed') {
    ports.printError(failureText(outcome.errorCode, outcome.database));
    return 1;
  }
  if (outcome.status === 'ambiguous') {
    const list = outcome.subfolders.map((subfolder) => `  - ${subfolder}\n`).join('');
    ports.printError(
      `The backups root has no backup, but ${String(outcome.subfolders.length)} subfolders have one:\n${list}Choose one and repeat the command with --subfolder <subfolder> (pnpm run prod:recover -- --subfolder <subfolder>). Nothing was changed.\n`,
    );
    return 1;
  }
  const objects = recoverObjectsLines(outcome.objectsRestored, outcome.objectsMissing).map((line) => `${line}\n`);
  ports.print(
    `Recovery complete from ${outcome.fileName}. Migrations applied: ${String(outcome.migrationsApplied)}. Log in with the same password as before.\n${objects.join('')}`,
  );
  return 0;
}
