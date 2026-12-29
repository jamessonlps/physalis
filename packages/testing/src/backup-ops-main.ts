import { BackupErrorCode } from '@physalis/contracts';
import { openBackupOps } from '@physalis/core';
import { readDatabaseUrl } from '@physalis/db';

const [outcome, code] = process.argv.slice(2);
if (outcome !== 'ok' && outcome !== 'failed') {
  console.error('usage: backup-ops-main.ts ok | failed <backup error code>');
  process.exit(2);
}
let errorCode: BackupErrorCode | null = null;
if (outcome === 'failed') {
  const parsed = BackupErrorCode.safeParse(code);
  if (!parsed.success) {
    console.error('unknown backup error code');
    process.exit(2);
  }
  errorCode = parsed.data;
}

const opened = openBackupOps(readDatabaseUrl(process.env));
try {
  const taken = await opened.ops.takeDestinationValidationRequest(new Date());
  if (taken === null) {
    console.log(JSON.stringify({ taken: false, recorded: false }));
    process.exitCode = 3;
  } else {
    const result = errorCode === null ? { requestedAt: taken.requestedAt, ok: true as const } : { requestedAt: taken.requestedAt, ok: false as const, errorCode };
    const recorded = await opened.ops.recordDestinationValidation(result, new Date());
    console.log(JSON.stringify({ taken: true, recorded }));
  }
} finally {
  await opened.close();
}
