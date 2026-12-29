import {
  BackupDestinationState,
  BackupOpsPublicKey,
  BackupOverviewState,
  BackupRunSummary,
  BackupValidationView,
  RequestDestinationValidationResponse,
  UpdateBackupDestinationState,
  validation,
  type BackupOperation,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { backupRuns, backupSettings, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, desc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import {
  evaluateBackup,
  isServiceActive,
  parseSealedDestination,
  sameS3Fields,
  REQUEST_DESTINATION_VALIDATION_OPERATION,
  UPDATE_BACKUP_DESTINATION_OPERATION,
  type BackupHistory,
  type NormalizedBackupDestination,
} from '../domain/backup.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import type { BackupStateForOps, OpsRunHistory, RequestDestinationValidationResult, UpdateBackupDestinationResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { writeAdmin } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export type SettingsRow = typeof backupSettings.$inferSelect;

const DEFAULT_SETTINGS: SettingsRow = {
  singleton: true,
  destinationKind: 'folder',
  folderPath: '',
  s3Endpoint: null,
  s3Region: null,
  s3Bucket: null,
  s3Prefix: null,
  s3ForcePathStyle: null,
  s3AccessKeyId: null,
  s3SecretSealed: null,
  opsPublicKey: null,
  opsKeyId: null,
  opsHeartbeatAt: null,
  validationStatus: 'never',
  validationRequestedAt: null,
  validationTakenAt: null,
  validatedAt: null,
  validationErrorCode: null,
  updatedAt: new Date(0),
};

export async function readSettings(tx: Transaction): Promise<SettingsRow> {
  const [row] = await tx.select().from(backupSettings);
  return row ?? DEFAULT_SETTINGS;
}

async function lockSettings(tx: Transaction): Promise<void> {
  await tx.insert(backupSettings).values({ singleton: true }).onConflictDoNothing();
  await tx.select({ singleton: backupSettings.singleton }).from(backupSettings).for('update');
}

function isoOrNull(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function destinationView(row: SettingsRow): BackupDestinationState {
  if (row.destinationKind === 'folder') return BackupDestinationState.parse({ kind: 'folder', path: row.folderPath });
  return BackupDestinationState.parse({
    kind: 's3',
    endpoint: row.s3Endpoint,
    region: row.s3Region,
    bucket: row.s3Bucket,
    prefix: row.s3Prefix,
    forcePathStyle: row.s3ForcePathStyle,
    accessKeyId: row.s3AccessKeyId,
    hasSecret: row.s3SecretSealed !== null,
  });
}

export function validationView(row: SettingsRow): BackupValidationView {
  return BackupValidationView.parse({
    status: row.validationStatus,
    requestedAt: isoOrNull(row.validationRequestedAt),
    validatedAt: isoOrNull(row.validatedAt),
    errorCode: row.validationErrorCode,
  });
}

const RUN_COLUMNS = {
  status: backupRuns.status,
  startedAt: backupRuns.startedAt,
  finishedAt: backupRuns.finishedAt,
  sizeBytes: backupRuns.sizeBytes,
  destinationKind: backupRuns.destinationKind,
  errorCode: backupRuns.errorCode,
};

async function latestRun(tx: Transaction, operation: BackupOperation, only?: 'ok' | 'finished') {
  const [row] = await tx
    .select(RUN_COLUMNS)
    .from(backupRuns)
    .where(
      and(
        eq(backupRuns.operation, operation),
        only === 'ok' ? eq(backupRuns.status, 'ok') : only === 'finished' ? ne(backupRuns.status, 'running') : undefined,
      ),
    )
    .orderBy(desc(backupRuns.startedAt), desc(backupRuns.id))
    .limit(1);
  return row;
}

async function readHistory(
  tx: Transaction,
  operation: BackupOperation,
): Promise<{ readonly last: BackupRunSummary | null; readonly history: BackupHistory; readonly lastFinishedAt: Date | null }> {
  const last = await latestRun(tx, operation);
  const finished = await latestRun(tx, operation, 'finished');
  const ok = await latestRun(tx, operation, 'ok');
  return {
    last:
      last === undefined
        ? null
        : BackupRunSummary.parse({
            status: last.status,
            startedAt: last.startedAt.toISOString(),
            finishedAt: isoOrNull(last.finishedAt),
            sizeBytes: last.sizeBytes,
            destinationKind: last.destinationKind,
            errorCode: last.errorCode,
          }),
    history: { lastOkAt: ok === undefined ? null : ok.finishedAt, lastFailed: finished?.status === 'failed' },
    lastFinishedAt: finished?.finishedAt ?? null,
  };
}

export async function getBackupOverview(db: Database, context: ExecutionContextInput, now: Date): Promise<BackupOverviewState> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.backupOverviewRead, spanAttributes(ctx, FEATURES.backup), () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      return (await readOverview(tx, now)).overview;
    }),
  );
}

export async function readOverview(tx: Transaction, now: Date): Promise<BackupStateForOps> {
  const settings = await readSettings(tx);
  const backup = await readHistory(tx, 'backup');
  const restoreDrill = await readHistory(tx, 'restore_drill');
  return {
    overview: BackupOverviewState.parse({
      evaluation: evaluateBackup(
        { backup: backup.history, restoreDrill: restoreDrill.history, heartbeatAt: settings.opsHeartbeatAt, validationStatus: settings.validationStatus },
        now,
      ),
      lastBackup: backup.last,
      lastRestoreDrill: restoreDrill.last,
      destination: destinationView(settings),
      validation: validationView(settings),
      serviceActive: isServiceActive(settings.opsHeartbeatAt, now),
    }),
    heartbeatAt: settings.opsHeartbeatAt,
    backup: runHistoryOf(backup),
    restoreDrill: runHistoryOf(restoreDrill),
  };
}

function runHistoryOf(read: { readonly history: BackupHistory; readonly lastFinishedAt: Date | null }): OpsRunHistory {
  return {
    lastOkAt: read.history.lastOkAt,
    lastFinished: read.lastFinishedAt === null ? null : { failed: read.history.lastFailed, finishedAt: read.lastFinishedAt },
  };
}

export async function checkBackupAccess(db: Database, context: ExecutionContextInput): Promise<void> {
  const ctx = parseContext(context);
  await withSpan(SPAN_NAMES.backupOverviewRead, spanAttributes(ctx, FEATURES.backup), () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
    }),
  );
}

export async function getBackupSealingKey(db: Database, context: ExecutionContextInput): Promise<string | null> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.backupSealingKeyRead, spanAttributes(ctx, FEATURES.backup), () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const { opsPublicKey } = await readSettings(tx);
      return opsPublicKey === null ? null : BackupOpsPublicKey.parse(opsPublicKey);
    }),
  );
}

function pendingValidation(now: Date) {
  return {
    validationStatus: 'pending',
    validationRequestedAt: now,
    validationTakenAt: null,
    validatedAt: null,
    validationErrorCode: null,
    updatedAt: now,
  } as const;
}

const StoredS3 = z.object({
  s3Endpoint: z.string(),
  s3Region: z.string(),
  s3Bucket: z.string(),
  s3Prefix: z.string(),
  s3ForcePathStyle: z.boolean(),
  s3AccessKeyId: z.string(),
  s3SecretSealed: z.string(),
});

function sealToKeep(stored: SettingsRow, request: Extract<NormalizedBackupDestination, { kind: 's3' }>): string {
  if (request.secretSealed !== null) return request.secretSealed;
  const kept = StoredS3.safeParse(stored);
  if (
    kept.success &&
    sameS3Fields(
      {
        endpoint: kept.data.s3Endpoint,
        region: kept.data.s3Region,
        bucket: kept.data.s3Bucket,
        prefix: kept.data.s3Prefix,
        forcePathStyle: kept.data.s3ForcePathStyle,
        accessKeyId: kept.data.s3AccessKeyId,
      },
      request,
    )
  ) {
    return kept.data.s3SecretSealed;
  }
  throw new DomainFailure(validation([{ path: ['secretAccessKey'], code: 'required' }]));
}

function snapshot(row: SettingsRow) {
  return { destination: destinationView(row), validationStatus: row.validationStatus };
}

export async function updateBackupDestination(
  db: Database,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
  now: Date,
): Promise<UpdateBackupDestinationResult> {
  const outcome = await writeAdmin(db, context, input, idempotencyKey, {
    span: SPAN_NAMES.backupDestinationUpdate,
    feature: FEATURES.backup,
    operation: UPDATE_BACKUP_DESTINATION_OPERATION,
    storedSchema: UpdateBackupDestinationState,
    normalize: parseSealedDestination,
    hash: (request) =>
      request.kind === 'folder'
        ? { kind: 'folder', path: request.path }
        : {
            kind: 's3',
            endpoint: request.endpoint,
            region: request.region,
            bucket: request.bucket,
            prefix: request.prefix,
            forcePathStyle: request.forcePathStyle,
            accessKeyId: request.accessKeyId,
            secretProvided: request.secretSealed !== null,
          },
    run: async (tx, _ctx, _userId, request) => {
      await lockSettings(tx);
      const before = await readSettings(tx);
      const values =
        request.kind === 'folder'
          ? { destinationKind: 'folder' as const, folderPath: request.path }
          : {
              destinationKind: 's3' as const,
              s3Endpoint: request.endpoint,
              s3Region: request.region,
              s3Bucket: request.bucket,
              s3Prefix: request.prefix,
              s3ForcePathStyle: request.forcePathStyle,
              s3AccessKeyId: request.accessKeyId,
              s3SecretSealed: sealToKeep(before, request),
            };
      await tx
        .update(backupSettings)
        .set({ ...values, ...pendingValidation(now) })
        .where(eq(backupSettings.singleton, true));
      const after = await readSettings(tx);
      const stored = UpdateBackupDestinationState.parse({ destination: destinationView(after), validation: validationView(after) });
      return { stored, fresh: stored, before: snapshot(before), after: snapshot(after) };
    },
  });
  if (outcome.replayed) return { response: outcome.stored, replayed: true };
  return { response: outcome.fresh, replayed: false };
}

export async function requestDestinationValidation(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  now: Date,
): Promise<RequestDestinationValidationResult> {
  const outcome = await writeAdmin(db, context, null, idempotencyKey, {
    span: SPAN_NAMES.backupValidationRequest,
    feature: FEATURES.backup,
    operation: REQUEST_DESTINATION_VALIDATION_OPERATION,
    storedSchema: RequestDestinationValidationResponse,
    normalize: () => null,
    hash: () => ({}),
    run: async (tx) => {
      await lockSettings(tx);
      const before = await readSettings(tx);
      await tx.update(backupSettings).set(pendingValidation(now)).where(eq(backupSettings.singleton, true));
      const after = await readSettings(tx);
      const stored = RequestDestinationValidationResponse.parse({ validation: validationView(after) });
      return { stored, fresh: stored, before: snapshot(before), after: snapshot(after) };
    },
  });
  if (outcome.replayed) return { response: outcome.stored, replayed: true };
  return { response: outcome.fresh, replayed: false };
}
