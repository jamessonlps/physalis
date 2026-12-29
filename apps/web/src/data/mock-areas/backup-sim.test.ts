import { describe, expect, it } from 'vitest';
import type { BackupDestinationInput } from '@physalis/ui';

import {
  evaluateBackup,
  finishSimulatedValidation,
  initialBackup,
  listSimulatedFolder,
  requestSimulatedValidation,
  saveSimulatedDestination,
  SIMULATED_BACKUP_ROOT_LABEL,
  SIMULATED_FOLDERS,
  simulatedFolderTree,
  simulatedValidationOutcome,
} from './backup-sim';

const NOW = new Date('2026-11-11T12:00:00.000Z');
const LATER = new Date('2026-11-11T12:00:30.000Z');

const S3: Extract<BackupDestinationInput, { kind: 's3' }> = {
  kind: 's3',
  endpoint: 'https://s3.example.test',
  region: 'us-east-1',
  bucket: 'my-bucket',
  prefix: 'physalis/',
  forcePathStyle: true,
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'test-secret-value',
};

describe('simulated backup', () => {
  it('[web:backup-mock] the starting state is up to date, with the folder validated', () => {
    const overview = initialBackup(NOW);

    expect(overview.evaluation).toEqual({ level: 'ok', reasons: [] });
    expect(overview.destination).toEqual({ kind: 'folder', path: '', rootLabel: SIMULATED_BACKUP_ROOT_LABEL });
    expect(overview.serviceActive).toBe(true);
  });

  it('[web:backup-mock] the notice repeats the rule: 36 hours without a backup, 35 days without a test, failures and a stopped service', () => {
    const base = initialBackup(NOW);
    const failedRun = { ...base.lastBackup, status: 'failed' as const, errorCode: 'folder_unavailable', startedAt: NOW.toISOString(), finishedAt: null, sizeBytes: null, destinationKind: 'folder' as const };
    const overdue = { ...failedRun, status: 'ok' as const, errorCode: null, startedAt: '2026-11-09T00:00:00.000Z', finishedAt: '2026-11-09T00:03:00.000Z' };
    const oldDrill = { ...overdue, startedAt: '2026-09-01T00:00:00.000Z', finishedAt: '2026-09-01T00:05:00.000Z' };

    expect(evaluateBackup({ ...base, lastBackup: null, lastRestoreDrill: null }, NOW)).toEqual({
      level: 'warning',
      reasons: ['no_backup_yet', 'no_restore_drill_yet'],
    });
    expect(evaluateBackup({ ...base, lastBackup: failedRun }, NOW)).toEqual({ level: 'error', reasons: ['last_backup_failed'] });
    expect(evaluateBackup({ ...base, lastBackup: overdue }, NOW)).toEqual({ level: 'warning', reasons: ['backup_overdue'] });
    expect(evaluateBackup({ ...base, lastRestoreDrill: oldDrill }, NOW)).toEqual({ level: 'warning', reasons: ['restore_drill_overdue'] });
    expect(evaluateBackup({ ...base, lastRestoreDrill: failedRun }, NOW)).toEqual({ level: 'error', reasons: ['last_restore_drill_failed'] });
    expect(evaluateBackup({ ...base, serviceActive: false }, NOW)).toEqual({ level: 'warning', reasons: ['service_stopped'] });
    expect(evaluateBackup({ ...base, validation: { ...base.validation, status: 'pending' } }, NOW).reasons).toEqual(['destination_not_validated']);
  });

  it('[web:backup-mock] switching to S3 only keeps that there is a secret, sets the validation back to pending, and never returns the secret', () => {
    const saved = saveSimulatedDestination(initialBackup(NOW), S3, NOW);

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.overview.destination).toMatchObject({ kind: 's3', bucket: 'my-bucket', hasSecret: true });
    expect(JSON.stringify(saved.overview)).not.toContain('test-secret-value');
    expect(saved.overview.validation.status).toBe('pending');
    expect(saved.overview.evaluation.reasons).toContain('destination_not_validated');
  });

  it('[web:backup-mock] without a new secret, the saved one only counts if the rest of the S3 did not change; otherwise the secret is required', () => {
    const first = saveSimulatedDestination(initialBackup(NOW), S3, NOW);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const kept = saveSimulatedDestination(first.overview, { ...S3, secretAccessKey: null }, NOW);
    const changed = saveSimulatedDestination(first.overview, { ...S3, bucket: 'other-bucket', secretAccessKey: null }, NOW);
    const fromFolder = saveSimulatedDestination(initialBackup(NOW), { ...S3, secretAccessKey: null }, NOW);

    expect(kept.ok).toBe(true);
    expect(changed).toEqual({ ok: false, field: 'secretAccessKey', code: 'required' });
    expect(fromFolder).toEqual({ ok: false, field: 'secretAccessKey', code: 'required' });
  });

  it('[web:backup-mock] going back to the folder carries no S3 field, and the requested validation ends with the destination\'s result', () => {
    const toFolder = saveSimulatedDestination(initialBackup(NOW), { kind: 'folder', path: 'Home/2026' }, NOW);
    expect(toFolder.ok && toFolder.overview.destination).toEqual({ kind: 'folder', path: 'Home/2026', rootLabel: SIMULATED_BACKUP_ROOT_LABEL });

    const pending = requestSimulatedValidation(initialBackup(NOW), NOW);
    expect(pending.validation).toEqual({ status: 'pending', requestedAt: NOW.toISOString(), validatedAt: null, errorCode: null });
    const done = finishSimulatedValidation(pending, LATER);
    expect(done.validation).toEqual({ status: 'ok', requestedAt: NOW.toISOString(), validatedAt: LATER.toISOString(), errorCode: null });
    expect(done.evaluation.level).toBe('ok');
  });

  it('[web:backup-mock] bucket "nonexistent" and access key "invalid" fail the validation, to see each state', () => {
    const destination = (patch: Partial<typeof S3>) => ({ ...S3, ...patch, hasSecret: true });

    expect(simulatedValidationOutcome({ kind: 'folder', path: '', rootLabel: null })).toEqual({ errorCode: null });
    expect(simulatedValidationOutcome(destination({ bucket: 'bucket-nonexistent' }))).toEqual({ errorCode: 'bucket_not_found' });
    expect(simulatedValidationOutcome(destination({ accessKeyId: 'invalid-key' }))).toEqual({ errorCode: 'invalid_credentials' });
    expect(simulatedValidationOutcome(destination({}))).toEqual({ errorCode: null });

    const failed = finishSimulatedValidation({ ...initialBackup(NOW), destination: destination({ bucket: 'bucket-nonexistent' }) }, LATER);
    expect(failed.validation).toMatchObject({ status: 'failed', errorCode: 'bucket_not_found', validatedAt: null });
  });

  it('[web:backup-mock] the fixed folder tree lists only the folders inside, in order, with the one above; a folder outside the tree does not exist', () => {
    expect(listSimulatedFolder('')).toEqual({
      path: '',
      parent: null,
      entries: [
        { name: 'Google Drive', path: 'Google Drive' },
        { name: 'OneDrive', path: 'OneDrive' },
        { name: 'Personal', path: 'Personal' },
      ],
      truncated: false,
    });
    expect(listSimulatedFolder('Google Drive')?.parent).toBe('');
    expect(listSimulatedFolder('Google Drive/Physalis')).toEqual({
      path: 'Google Drive/Physalis',
      parent: 'Google Drive',
      entries: [
        { name: '2026', path: 'Google Drive/Physalis/2026' },
        { name: 'Old', path: 'Google Drive/Physalis/Old' },
      ],
      truncated: false,
    });
    expect(listSimulatedFolder('Personal')?.entries).toEqual([]);
    expect(listSimulatedFolder('Google Drive/Does not exist')).toBeNull();
    for (const folder of SIMULATED_FOLDERS) expect(listSimulatedFolder(folder), folder).not.toBeNull();
  });

  it('[web:backup-mock] the new subfolder chosen now exists in the tree, with the ones above, as if the validation had created it', () => {
    expect(listSimulatedFolder('OneDrive/Backups 2026')).toBeNull();

    const created = ['OneDrive/Backups 2026', 'New/Old/2026'];
    expect(listSimulatedFolder('OneDrive/Backups 2026', created)).toEqual({ path: 'OneDrive/Backups 2026', parent: 'OneDrive', entries: [], truncated: false });
    expect(listSimulatedFolder('OneDrive', created)?.entries.map((entry) => entry.name)).toEqual(['Backups', 'Backups 2026']);
    expect(listSimulatedFolder('New/Old', created)?.entries).toEqual([{ name: '2026', path: 'New/Old/2026' }]);
    expect(listSimulatedFolder('', created)?.entries.map((entry) => entry.name)).toEqual(['Google Drive', 'New', 'OneDrive', 'Personal']);
    expect(simulatedFolderTree([])).toEqual(SIMULATED_FOLDERS);
  });
});
