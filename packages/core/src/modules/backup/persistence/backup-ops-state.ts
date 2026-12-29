import { backupRuns, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { eq, sql } from 'drizzle-orm';
import type { BackupStateForOps } from '../domain/results.ts';
import { readOverview } from './backup-settings.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const OPS_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.backup } as const;

export async function readBackupStateForOps(db: Database, now: Date): Promise<BackupStateForOps> {
  return withSpan(SPAN_NAMES.backupStateReadForOps, OPS_SPAN, () => inTransaction(db, (tx) => readOverview(tx, now)));
}

export async function closeOrphanedRuns(db: Database, now: Date): Promise<number> {
  return withSpan(SPAN_NAMES.backupRunCloseOrphans, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const closed = await tx
        .update(backupRuns)
        .set({
          status: 'failed',
          errorCode: 'internal',
          finishedAt: sql`greatest(${now.toISOString()}::timestamptz, ${backupRuns.startedAt})`,
        })
        .where(eq(backupRuns.status, 'running'))
        .returning({ id: backupRuns.id });
      return closed.length;
    }),
  );
}

export async function discardRunningRuns(db: Database): Promise<number> {
  return withSpan(SPAN_NAMES.backupRunDiscardRunning, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const discarded = await tx.delete(backupRuns).where(eq(backupRuns.status, 'running')).returning({ id: backupRuns.id });
      return discarded.length;
    }),
  );
}
