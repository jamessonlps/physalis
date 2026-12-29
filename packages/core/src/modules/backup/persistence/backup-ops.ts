import { BackupOpsKeyId, BackupOpsPublicKey, BackupSealedSecret, validation } from '@physalis/contracts';
import { backupRuns, backupSettings, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  parseDestinationValidationResult,
  parseFinishBackupRunInput,
  parseStartBackupRunInput,
  VALIDATION_TAKE_TIMEOUT_MS,
  type BackupDestinationForOps,
  type DestinationValidationResult,
  type FinishBackupRunInput,
  type StartBackupRunInput,
} from '../domain/backup.ts';
import type { BackupLockResult } from '../domain/results.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { readSettings } from './backup-settings.ts';
import { checkOutClient } from '../../../shared/persistence/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction, toPersistenceError } from '../../../shared/persistence/index.ts';

const OPS_SPAN = { workspace_id: 'none', session_id: NO_SESSION, feature: FEATURES.backup } as const;

export const BACKUP_LOCK_KEY = BigInt('0x4a5350424b').toString();

export async function withBackupLock<T>(db: Database, fn: () => Promise<T>): Promise<BackupLockResult<T>> {
  return withSpan(SPAN_NAMES.backupLockRun, OPS_SPAN, async (span) => {
    const held = await checkOutClient(db.$client);
    const client = held.client;
    let discard = true;
    try {
      const locked = await lockQuery(client, 'pg_try_advisory_lock');
      discard = false;
      if (!locked) {
        span.setAttribute(ATTRIBUTES.backupStatus, 'busy');
        return { status: 'busy' };
      }
      try {
        return { status: 'done', value: await fn() };
      } finally {
        await lockQuery(client, 'pg_advisory_unlock').catch(() => {
          discard = true;
        });
      }
    } finally {
      held.release(discard);
    }
  });
}

async function lockQuery(client: PoolClient, fn: 'pg_try_advisory_lock' | 'pg_advisory_unlock'): Promise<boolean> {
  try {
    const result = await client.query<{ locked: boolean }>(`select ${fn}($1::bigint) as locked`, [BACKUP_LOCK_KEY]);
    return result.rows.some((row) => row.locked);
  } catch (error) {
    throw toPersistenceError(error);
  }
}

const RunId = z.uuid();

export async function startBackupRun(db: Database, input: StartBackupRunInput, now: Date): Promise<{ readonly id: string }> {
  const request = parseStartBackupRunInput(input);
  return withSpan(SPAN_NAMES.backupRunStart, { ...OPS_SPAN, [ATTRIBUTES.backupOperation]: request.operation }, () =>
    inTransaction(db, async (tx) => {
      const [row] = await tx
        .insert(backupRuns)
        .values({ operation: request.operation, trigger: request.trigger, status: 'running', startedAt: now, destinationKind: request.destinationKind })
        .returning({ id: backupRuns.id });
      return z.object({ id: RunId }).parse(row);
    }),
  );
}

export async function finishBackupRun(db: Database, runId: string, input: FinishBackupRunInput, now: Date): Promise<void> {
  const id = parseOrFail(RunId, runId, ['id']);
  const result = parseFinishBackupRunInput(input);
  await withSpan(
    SPAN_NAMES.backupRunFinish,
    { ...OPS_SPAN, [ATTRIBUTES.backupStatus]: result.ok ? 'ok' : 'failed', ...(result.ok ? {} : { [ATTRIBUTES.backupErrorCode]: result.errorCode }) },
    () =>
      inTransaction(db, async (tx) => {
        const [run] = await tx
          .select({ operation: backupRuns.operation, status: backupRuns.status, startedAt: backupRuns.startedAt })
          .from(backupRuns)
          .where(eq(backupRuns.id, id))
          .for('update');
        if (run === undefined) throw new DomainFailure(validation([{ path: ['id'], code: 'unknown_run' }]));
        if (run.status !== 'running') throw new DomainFailure(validation([{ path: ['id'], code: 'already_finished' }]));
        const files = { fileName: result.fileName, sizeBytes: result.sizeBytes, sha256: result.sha256 };
        if (run.operation === 'destination_check') {
          const present = Object.entries(files).filter(([, value]) => value !== undefined);
          if (present.length > 0) throw new DomainFailure(validation(present.map(([name]) => ({ path: [name], code: 'not_allowed' }))));
        }
        if (run.operation === 'backup' && result.ok) {
          const missing = Object.entries(files).filter(([, value]) => value === undefined);
          if (missing.length > 0) throw new DomainFailure(validation(missing.map(([name]) => ({ path: [name], code: 'required' }))));
        }
        await tx
          .update(backupRuns)
          .set({
            status: result.ok ? 'ok' : 'failed',
            finishedAt: sql`greatest(${now.toISOString()}::timestamptz, ${backupRuns.startedAt})`,
            errorCode: result.ok ? null : result.errorCode,
            fileName: result.fileName ?? null,
            sizeBytes: result.sizeBytes ?? null,
            sha256: result.sha256 ?? null,
            details: result.details ?? {},
          })
          .where(eq(backupRuns.id, id));
      }),
  );
}

export async function publishOpsKey(db: Database, publicKey: string, keyId: string, now: Date): Promise<void> {
  const key = parseOrFail(BackupOpsPublicKey, publicKey, ['publicKey']);
  const id = parseOrFail(BackupOpsKeyId, keyId, ['keyId']);
  await withSpan(SPAN_NAMES.backupOpsKeyPublish, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const keys = { opsPublicKey: key, opsKeyId: id, updatedAt: now };
      await tx.insert(backupSettings).values({ singleton: true, ...keys }).onConflictDoUpdate({ target: backupSettings.singleton, set: keys });
    }),
  );
}

export async function recordOpsHeartbeat(db: Database, now: Date): Promise<void> {
  await withSpan(SPAN_NAMES.backupOpsHeartbeat, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      await tx
        .insert(backupSettings)
        .values({ singleton: true, opsHeartbeatAt: now })
        .onConflictDoUpdate({ target: backupSettings.singleton, set: { opsHeartbeatAt: now } });
    }),
  );
}

const TakenRequest = z.object({ requestedAt: z.date() });

export async function takeDestinationValidationRequest(db: Database, now: Date): Promise<{ readonly requestedAt: Date } | null> {
  return withSpan(SPAN_NAMES.backupValidationTake, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const [row] = await tx
        .update(backupSettings)
        .set({ validationTakenAt: now })
        .where(
          and(
            eq(backupSettings.validationStatus, 'pending'),
            or(isNull(backupSettings.validationTakenAt), lt(backupSettings.validationTakenAt, new Date(now.getTime() - VALIDATION_TAKE_TIMEOUT_MS))),
          ),
        )
        .returning({ requestedAt: backupSettings.validationRequestedAt });
      return row === undefined ? null : TakenRequest.parse(row);
    }),
  );
}

export async function recordDestinationValidation(db: Database, result: DestinationValidationResult, now: Date): Promise<boolean> {
  const parsed = parseDestinationValidationResult(result);
  return withSpan(SPAN_NAMES.backupValidationRecord, { ...OPS_SPAN, [ATTRIBUTES.backupStatus]: parsed.ok ? 'ok' : 'failed' }, () =>
    inTransaction(db, async (tx) => {
      const applied = await tx
        .update(backupSettings)
        .set({
          validationStatus: parsed.ok ? 'ok' : 'failed',
          validatedAt: now,
          validationErrorCode: parsed.ok ? null : parsed.errorCode,
          updatedAt: now,
        })
        .where(
          and(
            eq(backupSettings.validationStatus, 'pending'),
            isNotNull(backupSettings.validationTakenAt),
            eq(backupSettings.validationRequestedAt, parsed.requestedAt),
          ),
        )
        .returning({ singleton: backupSettings.singleton });
      return applied.length > 0;
    }),
  );
}

const StoredS3Destination = z.object({
  destinationKind: z.literal('s3'),
  s3Endpoint: z.string(),
  s3Region: z.string(),
  s3Bucket: z.string(),
  s3Prefix: z.string(),
  s3ForcePathStyle: z.boolean(),
  s3AccessKeyId: z.string(),
  s3SecretSealed: z.string(),
});

export async function readBackupDestinationForOps(db: Database): Promise<BackupDestinationForOps> {
  return withSpan(SPAN_NAMES.backupDestinationReadForOps, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const row = await readSettings(tx);
      if (row.destinationKind === 'folder') return { kind: 'folder', path: row.folderPath };
      const s3 = StoredS3Destination.parse(row);
      return {
        kind: 's3',
        endpoint: s3.s3Endpoint,
        region: s3.s3Region,
        bucket: s3.s3Bucket,
        prefix: s3.s3Prefix,
        forcePathStyle: s3.s3ForcePathStyle,
        accessKeyId: s3.s3AccessKeyId,
        secretSealed: s3.s3SecretSealed,
      };
    }),
  );
}

export async function readKeyStateForOps(db: Database): Promise<{ readonly publishedKeyId: string | null; readonly sealedSecret: string | null }> {
  return withSpan(SPAN_NAMES.backupOpsKeyRead, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      const [row] = await tx.select({ publishedKeyId: backupSettings.opsKeyId, sealedSecret: backupSettings.s3SecretSealed }).from(backupSettings);
      return row ?? { publishedKeyId: null, sealedSecret: null };
    }),
  );
}

export interface KeyRotationCommit {
  readonly expectedSealedSecret: string | null;
  readonly sealedSecret: string | null;
  readonly publicKey: string;
  readonly keyId: string;
}

export async function commitKeyRotation(db: Database, input: KeyRotationCommit, now: Date): Promise<boolean> {
  const key = parseOrFail(BackupOpsPublicKey, input.publicKey, ['publicKey']);
  const id = parseOrFail(BackupOpsKeyId, input.keyId, ['keyId']);
  const expected = parseOrFail(BackupSealedSecret.nullable(), input.expectedSealedSecret, ['expectedSealedSecret']);
  const sealed = parseOrFail(BackupSealedSecret.nullable(), input.sealedSecret, ['sealedSecret']);
  if (expected === null && sealed !== null) throw new DomainFailure(validation([{ path: ['sealedSecret'], code: 'not_allowed' }]));
  return withSpan(SPAN_NAMES.backupOpsKeyCommitRotation, OPS_SPAN, () =>
    inTransaction(db, async (tx) => {
      await tx.insert(backupSettings).values({ singleton: true }).onConflictDoNothing();
      const applied = await tx
        .update(backupSettings)
        .set({ opsPublicKey: key, opsKeyId: id, updatedAt: now, ...(sealed === null ? {} : { s3SecretSealed: sealed }) })
        .where(and(eq(backupSettings.singleton, true), expected === null ? isNull(backupSettings.s3SecretSealed) : eq(backupSettings.s3SecretSealed, expected)))
        .returning({ singleton: backupSettings.singleton });
      return applied.length > 0;
    }),
  );
}
