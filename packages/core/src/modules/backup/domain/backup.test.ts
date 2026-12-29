import { describe, expect, it } from 'vitest';
import {
  BACKUP_DETAILS_MAX_KEYS,
  BACKUP_OVERDUE_MS,
  evaluateBackup,
  HEARTBEAT_MAX_AGE_MS,
  isServiceActive,
  parseDestinationValidationResult,
  parseFinishBackupRunInput,
  parseSealedDestination,
  parseStartBackupRunInput,
  RESTORE_DRILL_OVERDUE_MS,
  sameS3Fields,
  type BackupEvaluationState,
  type BackupHistory,
} from './backup.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const NEVER: BackupHistory = { lastOkAt: null, lastFailed: false };

function healthy(overrides: Partial<BackupEvaluationState> = {}): BackupEvaluationState {
  return {
    backup: { lastOkAt: ago(HOUR), lastFailed: false },
    restoreDrill: { lastOkAt: ago(DAY), lastFailed: false },
    heartbeatAt: ago(MINUTE),
    validationStatus: 'ok',
    ...overrides,
  };
}

describe('backup warning rule', () => {
  it('an up-to-date state has no warning', () => {
    expect(evaluateBackup(healthy(), NOW)).toEqual({ level: 'ok', reasons: [] });
  });

  it('[core:backup-never] with no backup nor restore test, the warning is attention, with both absence reasons', () => {
    const state = healthy({ backup: NEVER, restoreDrill: NEVER });

    expect(evaluateBackup(state, NOW)).toEqual({ level: 'warning', reasons: ['no_backup_yet', 'no_restore_drill_yet'] });
  });

  it('[core:backup-never] the absence of backup adds up with a stopped service and an unvalidated destination, in the order of the contract', () => {
    const state: BackupEvaluationState = { backup: NEVER, restoreDrill: NEVER, heartbeatAt: null, validationStatus: 'never' };

    expect(evaluateBackup(state, NOW)).toEqual({
      level: 'warning',
      reasons: ['no_backup_yet', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'],
    });
  });

  it('[core:backup-notice-36h] with 35 h 59 min since the last backup it is up to date; with 36 h 01 min, late', () => {
    const justInTime = healthy({ backup: { lastOkAt: ago(BACKUP_OVERDUE_MS - MINUTE), lastFailed: false } });
    const exactly = healthy({ backup: { lastOkAt: ago(BACKUP_OVERDUE_MS), lastFailed: false } });
    const late = healthy({ backup: { lastOkAt: ago(BACKUP_OVERDUE_MS + MINUTE), lastFailed: false } });

    expect(evaluateBackup(justInTime, NOW)).toEqual({ level: 'ok', reasons: [] });
    expect(evaluateBackup(exactly, NOW)).toEqual({ level: 'ok', reasons: [] });
    expect(evaluateBackup(late, NOW)).toEqual({ level: 'warning', reasons: ['backup_overdue'] });
  });

  it('[core:backup-error-last-failed] the last failed backup attempt is an error, even with a recent backup that succeeded', () => {
    const state = healthy({ backup: { lastOkAt: ago(2 * HOUR), lastFailed: true } });

    expect(evaluateBackup(state, NOW)).toEqual({ level: 'error', reasons: ['last_backup_failed'] });
  });

  it('[core:backup-error-last-failed] with no successful backup at all, the failure comes together with the absence', () => {
    const state = healthy({ backup: { lastOkAt: null, lastFailed: true } });

    expect(evaluateBackup(state, NOW)).toEqual({ level: 'error', reasons: ['no_backup_yet', 'last_backup_failed'] });
  });

  it('[core:backup-error-last-failed] the restore test that failed is also an error', () => {
    const state = healthy({ restoreDrill: { lastOkAt: ago(DAY), lastFailed: true } });

    expect(evaluateBackup(state, NOW)).toEqual({ level: 'error', reasons: ['last_restore_drill_failed'] });
  });

  it('[core:backup-error-last-failed] the error prevails over the late and stopped-service warnings, and all the reasons appear', () => {
    const state: BackupEvaluationState = {
      backup: { lastOkAt: ago(2 * DAY), lastFailed: true },
      restoreDrill: NEVER,
      heartbeatAt: null,
      validationStatus: 'failed',
    };

    expect(evaluateBackup(state, NOW)).toEqual({
      level: 'error',
      reasons: ['backup_overdue', 'last_backup_failed', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'],
    });
  });

  it('[core:backup-notice-restore-35d] with 34 days 23 h since the last restore test it is up to date; with 35 days 1 h, late', () => {
    const justInTime = healthy({ restoreDrill: { lastOkAt: ago(RESTORE_DRILL_OVERDUE_MS - HOUR), lastFailed: false } });
    const exactly = healthy({ restoreDrill: { lastOkAt: ago(RESTORE_DRILL_OVERDUE_MS), lastFailed: false } });
    const late = healthy({ restoreDrill: { lastOkAt: ago(RESTORE_DRILL_OVERDUE_MS + HOUR), lastFailed: false } });

    expect(evaluateBackup(justInTime, NOW)).toEqual({ level: 'ok', reasons: [] });
    expect(evaluateBackup(exactly, NOW)).toEqual({ level: 'ok', reasons: [] });
    expect(evaluateBackup(late, NOW)).toEqual({ level: 'warning', reasons: ['restore_drill_overdue'] });
  });

  it('[core:backup-service-stopped] without a heartbeat, or with more than 5 minutes, the service is stopped; with exactly 5 minutes, still alive', () => {
    const never = healthy({ heartbeatAt: null });
    const alive = healthy({ heartbeatAt: ago(HEARTBEAT_MAX_AGE_MS) });
    const stopped = healthy({ heartbeatAt: ago(HEARTBEAT_MAX_AGE_MS + 1000) });

    expect(evaluateBackup(never, NOW)).toEqual({ level: 'warning', reasons: ['service_stopped'] });
    expect(evaluateBackup(alive, NOW)).toEqual({ level: 'ok', reasons: [] });
    expect(evaluateBackup(stopped, NOW)).toEqual({ level: 'warning', reasons: ['service_stopped'] });
  });

  it('[core:backup-service-stopped] isServiceActive is the same criterion as the rule', () => {
    expect(isServiceActive(null, NOW)).toBe(false);
    expect(isServiceActive(ago(HEARTBEAT_MAX_AGE_MS), NOW)).toBe(true);
    expect(isServiceActive(ago(HEARTBEAT_MAX_AGE_MS + 1000), NOW)).toBe(false);
  });

  it.each(['never', 'pending', 'failed'] as const)('[core:backup-destination-not-validated] destination with validation %s is an attention warning', (validationStatus) => {
    expect(evaluateBackup(healthy({ validationStatus }), NOW)).toEqual({ level: 'warning', reasons: ['destination_not_validated'] });
  });

  it('[core:backup-destination-not-validated] only the approved validation removes the warning', () => {
    expect(evaluateBackup(healthy({ validationStatus: 'ok' }), NOW).reasons).not.toContain('destination_not_validated');
  });
});

function issuesOf(parse: () => unknown) {
  try {
    parse();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('ops requests', () => {
  it('starting a run requires a valid operation, trigger and destination, and refuses an unknown field', () => {
    expect(parseStartBackupRunInput({ operation: 'backup', trigger: 'scheduled', destinationKind: 'folder' })).toEqual({
      operation: 'backup',
      trigger: 'scheduled',
      destinationKind: 'folder',
    });
    expect(issuesOf(() => parseStartBackupRunInput({ operation: 'backup', destinationKind: 'folder' })).map((issue) => issue.path)).toEqual([['trigger']]);
    expect(issuesOf(() => parseStartBackupRunInput({ operation: 'dump', trigger: 'manual', destinationKind: 's3' })).map((issue) => issue.path)).toEqual([['operation']]);
    expect(issuesOf(() => parseStartBackupRunInput({ operation: 'backup', trigger: 'manual', destinationKind: 's3', path: '/x' })).map((issue) => issue.code)).toEqual(['unrecognized_keys']);
  });

  it('finishing with a failure requires an error code from BACKUP_ERROR_CODES, never a message', () => {
    expect(parseFinishBackupRunInput({ ok: false, errorCode: 'pg_dump_failed' })).toEqual({ ok: false, errorCode: 'pg_dump_failed' });
    expect(issuesOf(() => parseFinishBackupRunInput({ ok: false, errorCode: 'connection refused to /home/x' })).map((issue) => issue.path)).toEqual([['errorCode']]);
    expect(issuesOf(() => parseFinishBackupRunInput({ ok: true, errorCode: 'internal' })).map((issue) => issue.code)).toEqual(['unrecognized_keys']);
  });

  it('details accepts only numbers and codes: free text, nested objects and keys outside the pattern are refused', () => {
    const ok = parseFinishBackupRunInput({ ok: true, details: { open_tasks: 12, tables_checked: 17, phase: 'restore_done' } });
    expect(ok).toMatchObject({ details: { open_tasks: 12, tables_checked: 17, phase: 'restore_done' } });
    for (const details of [{ title: 'Review the contract: client contract' }, { path: '/mnt/c/Users/x' }, { nested: { a: 1 } }, { 'Free key': 1 }, { n: Number.NaN }]) {
      expect(() => parseFinishBackupRunInput({ ok: true, details })).toThrow(DomainFailure);
    }
  });

  it('details refuses more than 64 keys', () => {
    const many = Object.fromEntries(Array.from({ length: BACKUP_DETAILS_MAX_KEYS + 1 }, (_, index) => [`t${String(index)}`, index]));
    const fits = Object.fromEntries(Array.from({ length: BACKUP_DETAILS_MAX_KEYS }, (_, index) => [`t${String(index)}`, index]));

    expect(() => parseFinishBackupRunInput({ ok: true, details: many })).toThrow(DomainFailure);
    expect(parseFinishBackupRunInput({ ok: true, details: fits })).toMatchObject({ ok: true });
  });

  it('a run file has a name, an integer size and a lowercase hexadecimal sha256', () => {
    const sha256 = 'a'.repeat(64);
    expect(parseFinishBackupRunInput({ ok: true, fileName: 'physalis-daily-20261110T120000Z-ab12.phsbk', sizeBytes: 10, sha256 })).toMatchObject({ sizeBytes: 10, sha256 });
    for (const bad of [{ sizeBytes: -1 }, { sizeBytes: 1.5 }, { sha256: 'A'.repeat(64) }, { sha256: 'abc' }, { fileName: '' }]) {
      expect(() => parseFinishBackupRunInput({ ok: true, ...bad })).toThrow(DomainFailure);
    }
  });

  it('the destination validation result carries the date of the request it fulfilled and, on failure, a code', () => {
    const requestedAt = new Date('2026-11-10T11:00:00.000Z');
    expect(parseDestinationValidationResult({ requestedAt, ok: true })).toEqual({ requestedAt, ok: true });
    expect(parseDestinationValidationResult({ requestedAt, ok: false, errorCode: 'access_denied' })).toEqual({ requestedAt, ok: false, errorCode: 'access_denied' });
    expect(() => parseDestinationValidationResult({ requestedAt, ok: false })).toThrow(DomainFailure);
    expect(() => parseDestinationValidationResult({ requestedAt: '2026-11-10', ok: true })).toThrow(DomainFailure);
  });

  it('the destination with a sealed secret accepts only the seal, never the secret in plain text', () => {
    const s3 = {
      kind: 's3',
      endpoint: 'https://s3.example.test',
      region: 'us-east-1',
      bucket: 'my-bucket',
      prefix: 'physalis/',
      forcePathStyle: true,
      accessKeyId: 'AKIAEXAMPLE',
    };
    expect(parseSealedDestination({ kind: 'folder' })).toEqual({ kind: 'folder', path: '' });
    expect(parseSealedDestination({ kind: 'folder', path: 'a/b' })).toEqual({ kind: 'folder', path: 'a/b' });
    expect(issuesOf(() => parseSealedDestination({ kind: 'folder', path: '../outside' })).map((issue) => issue.path)).toEqual([['path']]);
    expect(parseSealedDestination({ ...s3, secretSealed: null })).toMatchObject({ secretSealed: null });
    expect(parseSealedDestination({ ...s3, secretSealed: 'physalis-sealed-v1:AAAA' })).toMatchObject({ secretSealed: 'physalis-sealed-v1:AAAA' });
    expect(issuesOf(() => parseSealedDestination({ ...s3, secretSealed: 'secret-in-light' })).map((issue) => issue.path)).toEqual([['secretSealed']]);
    expect(issuesOf(() => parseSealedDestination({ ...s3, secretAccessKey: 'secret-in-light', secretSealed: null })).map((issue) => issue.code)).toEqual(['unrecognized_keys']);
  });

  it('two sets of S3 fields are equal only when all the fields are equal', () => {
    const base = { endpoint: 'https://a.test', region: 'r', bucket: 'bucket-a', prefix: '', forcePathStyle: false, accessKeyId: 'K' };

    expect(sameS3Fields(base, { ...base })).toBe(true);
    for (const change of [{ endpoint: 'https://b.test' }, { region: 'x' }, { bucket: 'bucket-b' }, { prefix: 'p/' }, { forcePathStyle: true }, { accessKeyId: 'L' }]) {
      expect(sameS3Fields(base, { ...base, ...change })).toBe(false);
    }
  });
});
