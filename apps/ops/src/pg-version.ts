import { BackupError } from '@physalis/backup';

export function pgDumpMajorVersion(output: string): number {
  const match = /\(PostgreSQL\)\s+(\d+)(?:\.\d+)*/.exec(output);
  if (match?.[1] === undefined) throw new BackupError('pg_dump_version_mismatch', 'the --version output was not recognized');
  return Number(match[1]);
}

export function assertSameMajorVersion(pgDumpOutput: string, serverVersionNum: number): void {
  const dump = pgDumpMajorVersion(pgDumpOutput);
  const server = Math.floor(serverVersionNum / 10_000);
  if (dump !== server) throw new BackupError('pg_dump_version_mismatch', `pg_dump ${String(dump)}, server ${String(server)}`);
}
