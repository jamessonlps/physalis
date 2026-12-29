import './zod-runtime.ts';
import { z } from 'zod';
import { ATTACHMENT_MAX_BYTES } from './files.ts';

export const BACKUP_KINDS = ['daily', 'pre_migration', 'manual'] as const;
export const BackupKind = z.enum(BACKUP_KINDS);
export type BackupKind = z.infer<typeof BackupKind>;

export const BACKUP_ERROR_CODES = [
  'invalid_credentials',
  'bucket_not_found',
  'access_denied',
  'network_error',
  'timeout',
  'unexpected_response',
  'folder_unavailable',
  'rename_busy',
  'backup_not_found',
  'checksum_mismatch',
  'unknown_format',
  'unsupported_version',
  'wrong_key',
  'tampered_file',
  'invalid_manifest',
  'master_key_unreadable',
  'pg_dump_version_mismatch',
  'pg_dump_failed',
  'pg_restore_failed',
  'destination_not_configured',
  'no_backup_found',
  'count_mismatch',
  'task_read_failed',
  'search_miss',
  'api_start_failed',
  'database_not_empty',
  'objects_storage_unavailable',
  'busy',
  'internal',
] as const;
export const BackupErrorCode = z.enum(BACKUP_ERROR_CODES);
export type BackupErrorCode = z.infer<typeof BackupErrorCode>;

export const BACKUP_FILE_EXTENSION = '.phsbk';
export const BACKUP_MANIFEST_EXTENSION = '.json';
export const BACKUP_FILE_NAME_PATTERN = /^physalis-(daily|pre_migration|manual)-(\d{8}T\d{6}Z)-([0-9a-f]{4})\.phsbk$/;

export const BACKUP_OBJECTS_MAX = 100_000;
export const BACKUP_OBJECT_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const BackupObjectEntry = z
  .object({
    key: z.string().regex(BACKUP_OBJECT_KEY_PATTERN),
    sizeBytes: z.int().min(1).max(ATTACHMENT_MAX_BYTES),
  })
  .strict();
export type BackupObjectEntry = z.infer<typeof BackupObjectEntry>;

const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const NonNegativeInt = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const BackupManifest = z
  .object({
    formatVersion: z.literal(1),
    kind: BackupKind,
    createdAt: z.iso.datetime(),
    fileName: z.string().regex(BACKUP_FILE_NAME_PATTERN),
    sizeBytes: NonNegativeInt,
    sha256: Sha256Hex,
    keyId: z.string().regex(/^[0-9a-f]{8}$/),
    postgres: z
      .object({
        serverVersion: z.string().min(1).max(200),
        pgDumpVersion: z.string().min(1).max(200),
      })
      .strict(),
    lastMigration: z
      .object({
        hash: Sha256Hex,
        createdAt: NonNegativeInt,
      })
      .strict(),
    counts: z.record(z.string().min(1).max(200), NonNegativeInt),
    objects: z
      .array(BackupObjectEntry)
      .max(BACKUP_OBJECTS_MAX)
      .superRefine((entries, ctx) => {
        let previous: string | undefined;
        entries.forEach((entry, index) => {
          if (previous !== undefined && entry.key === previous) ctx.addIssue({ code: 'custom', message: 'duplicate key', path: [index, 'key'] });
          else if (previous !== undefined && entry.key < previous) ctx.addIssue({ code: 'custom', message: 'out of order', path: [index, 'key'] });
          previous = entry.key;
        });
      })
      .optional(),
  })
  .strict();
export type BackupManifest = z.infer<typeof BackupManifest>;

export const S3DestinationConfig = z
  .object({
    endpoint: z
      .url({ protocol: /^https?$/ })
      .refine((value) => {
        const url = new URL(value);
        return url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
      }),
    region: z.string().regex(/^[a-z0-9-]{1,64}$/),
    bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    prefix: z
      .string()
      .max(256)
      .regex(/^([A-Za-z0-9._-]+\/)*$/),
    forcePathStyle: z.boolean(),
    accessKeyId: z.string().regex(/^[\x21-\x7e]{1,256}$/),
    secretAccessKey: z.string().regex(/^[\x21-\x7e]{1,256}$/),
  })
  .strict();
export type S3DestinationConfig = z.infer<typeof S3DestinationConfig>;

export const BACKUP_OPERATIONS = ['backup', 'restore_drill', 'restore', 'destination_check'] as const;
export const BackupOperation = z.enum(BACKUP_OPERATIONS);
export type BackupOperation = z.infer<typeof BackupOperation>;

export const BACKUP_TRIGGERS = ['scheduled', 'pre_migration', 'manual'] as const;
export const BackupTrigger = z.enum(BACKUP_TRIGGERS);
export type BackupTrigger = z.infer<typeof BackupTrigger>;

export const BACKUP_RUN_STATUSES = ['running', 'ok', 'failed'] as const;
export const BackupRunStatus = z.enum(BACKUP_RUN_STATUSES);
export type BackupRunStatus = z.infer<typeof BackupRunStatus>;

export const BACKUP_DESTINATION_KINDS = ['folder', 's3'] as const;
export const BackupDestinationKind = z.enum(BACKUP_DESTINATION_KINDS);
export type BackupDestinationKind = z.infer<typeof BackupDestinationKind>;

export const BACKUP_VALIDATION_STATUSES = ['never', 'pending', 'ok', 'failed'] as const;
export const BackupValidationStatus = z.enum(BACKUP_VALIDATION_STATUSES);
export type BackupValidationStatus = z.infer<typeof BackupValidationStatus>;

export const BACKUP_EVALUATION_LEVELS = ['ok', 'warning', 'error'] as const;
export const BackupEvaluationLevel = z.enum(BACKUP_EVALUATION_LEVELS);
export type BackupEvaluationLevel = z.infer<typeof BackupEvaluationLevel>;

export const BACKUP_REASONS = [
  'no_backup_yet',
  'backup_overdue',
  'last_backup_failed',
  'no_restore_drill_yet',
  'restore_drill_overdue',
  'last_restore_drill_failed',
  'service_stopped',
  'destination_not_validated',
] as const;
export const BackupReason = z.enum(BACKUP_REASONS);
export type BackupReason = z.infer<typeof BackupReason>;

export const BACKUP_S3_SECRET_AAD = 'backup_settings:s3_secret_access_key';

export const BackupOpsPublicKey = z.string().regex(/^physalis-x25519-v1:[A-Za-z0-9_-]{43}$/);
export const BackupOpsKeyId = z.string().regex(/^[0-9a-f]{8}$/);

export const BackupSealedSecret = z
  .string()
  .max(1024)
  .regex(/^physalis-sealed-v1:[A-Za-z0-9_-]+$/);

const BackupIsoDateTime = z.iso.datetime();
const BackupByteCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const S3_PUBLIC_FIELDS = S3DestinationConfig.omit({ secretAccessKey: true });

export const BACKUP_FOLDER_PATH_MAX = 200;
export const BACKUP_FOLDER_LIST_MAX = 500;

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isBackupFolderPath(value: string): boolean {
  if (value === '') return true;
  if (value.length > BACKUP_FOLDER_PATH_MAX || value.includes('\\') || hasControlCharacter(value)) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

export const BackupFolderPath = z
  .string()
  .overwrite((value) => value.normalize('NFC'))
  .max(BACKUP_FOLDER_PATH_MAX, { abort: true })
  .refine(isBackupFolderPath, { message: 'path relative to root, without .., leading slash, or \\' });
export type BackupFolderPath = z.infer<typeof BackupFolderPath>;

export const BACKUP_FOLDER_ERROR_CODES = ['folder_not_found', 'folder_browser_unavailable', 'folder_unreadable', 'not_a_folder'] as const;
export const BackupFolderErrorCode = z.enum(BACKUP_FOLDER_ERROR_CODES);
export type BackupFolderErrorCode = z.infer<typeof BackupFolderErrorCode>;

export const BackupFolderEntry = z.strictObject({
  name: z.string().min(1).max(255),
  path: BackupFolderPath,
});
export type BackupFolderEntry = z.infer<typeof BackupFolderEntry>;

export const BackupFolderListing = z.strictObject({
  path: BackupFolderPath,
  parent: BackupFolderPath.nullable(),
  entries: z.array(BackupFolderEntry).max(BACKUP_FOLDER_LIST_MAX),
  truncated: z.boolean(),
});
export type BackupFolderListing = z.infer<typeof BackupFolderListing>;

export const UpdateBackupDestinationInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: BackupFolderPath.default('') }),
  z.strictObject({
    kind: z.literal('s3'),
    ...S3_PUBLIC_FIELDS.shape,
    secretAccessKey: S3DestinationConfig.shape.secretAccessKey.optional(),
  }),
]);
export type UpdateBackupDestinationInput = z.input<typeof UpdateBackupDestinationInput>;

export const SealedBackupDestinationInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: BackupFolderPath.default('') }),
  z.strictObject({
    kind: z.literal('s3'),
    ...S3_PUBLIC_FIELDS.shape,
    secretSealed: BackupSealedSecret.nullable(),
  }),
]);
export type SealedBackupDestinationInput = z.input<typeof SealedBackupDestinationInput>;

const S3DestinationView = z.strictObject({
  kind: z.literal('s3'),
  ...S3_PUBLIC_FIELDS.shape,
  hasSecret: z.boolean(),
});

export const BackupDestinationState = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('folder'), path: BackupFolderPath }), S3DestinationView]);
export type BackupDestinationState = z.infer<typeof BackupDestinationState>;

export const BackupDestinationView = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('folder'), path: BackupFolderPath, rootLabel: z.string().min(1).max(4096).nullable() }),
  S3DestinationView,
]);
export type BackupDestinationView = z.infer<typeof BackupDestinationView>;

export const BackupValidationView = z.strictObject({
  status: BackupValidationStatus,
  requestedAt: BackupIsoDateTime.nullable(),
  validatedAt: BackupIsoDateTime.nullable(),
  errorCode: BackupErrorCode.nullable(),
});
export type BackupValidationView = z.infer<typeof BackupValidationView>;

export const BackupRunSummary = z.strictObject({
  status: BackupRunStatus,
  startedAt: BackupIsoDateTime,
  finishedAt: BackupIsoDateTime.nullable(),
  sizeBytes: BackupByteCount.nullable(),
  destinationKind: BackupDestinationKind,
  errorCode: BackupErrorCode.nullable(),
});
export type BackupRunSummary = z.infer<typeof BackupRunSummary>;

export const BackupEvaluation = z.strictObject({
  level: BackupEvaluationLevel,
  reasons: z.array(BackupReason),
});
export type BackupEvaluation = z.infer<typeof BackupEvaluation>;

function overviewWith<Destination extends z.ZodType>(destination: Destination) {
  return z.strictObject({
    evaluation: BackupEvaluation,
    lastBackup: BackupRunSummary.nullable(),
    lastRestoreDrill: BackupRunSummary.nullable(),
    destination,
    validation: BackupValidationView,
    serviceActive: z.boolean(),
  });
}

export const BackupOverview = overviewWith(BackupDestinationView);
export type BackupOverview = z.infer<typeof BackupOverview>;

export const BackupOverviewState = overviewWith(BackupDestinationState);
export type BackupOverviewState = z.infer<typeof BackupOverviewState>;

export const UpdateBackupDestinationResponse = z.strictObject({
  destination: BackupDestinationView,
  validation: BackupValidationView,
});
export type UpdateBackupDestinationResponse = z.infer<typeof UpdateBackupDestinationResponse>;

export const UpdateBackupDestinationState = z.strictObject({
  destination: BackupDestinationState,
  validation: BackupValidationView,
});
export type UpdateBackupDestinationState = z.infer<typeof UpdateBackupDestinationState>;

export const RequestDestinationValidationResponse = z.strictObject({ validation: BackupValidationView });
export type RequestDestinationValidationResponse = z.infer<typeof RequestDestinationValidationResponse>;
