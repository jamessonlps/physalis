import type { BackupOverviewState, BackupRunSummary } from '@physalis/contracts';
import type { BackupStateForOps } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { formatStatus } from './status-format.ts';

const ok = (startedAt: string, sizeBytes: number | null): BackupRunSummary => ({ status: 'ok', startedAt, finishedAt: startedAt, sizeBytes, destinationKind: 'folder', errorCode: null });

function state(overview: Partial<BackupOverviewState>, heartbeatAt: Date | null): BackupStateForOps {
  return {
    overview: {
      evaluation: { level: 'ok', reasons: [] },
      lastBackup: null,
      lastRestoreDrill: null,
      destination: { kind: 'folder', path: '' },
      validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
      serviceActive: false,
      ...overview,
    },
    heartbeatAt,
    backup: { lastOkAt: null, lastFinished: null },
    restoreDrill: { lastOkAt: null, lastFinished: null },
  };
}

describe('status text', () => {
  it('[ops:status-format] everything up to date: dates year first in the Brasília time zone, the destination and the validation', () => {
    const text = formatStatus(
      state(
        {
          lastBackup: ok('2026-11-11T17:30:00.000Z', 12_899_328),
          lastRestoreDrill: ok('2026-11-01T05:00:00.000Z', null),
          destination: { kind: 's3', endpoint: 'https://s3.example.test', region: 'us-east-1', bucket: 'bucket-test', prefix: '', forcePathStyle: true, accessKeyId: 'AK', hasSecret: true },
          validation: { status: 'ok', requestedAt: '2026-11-10T11:59:00.000Z', validatedAt: '2026-11-10T12:00:00.000Z', errorCode: null },
          serviceActive: true,
        },
        new Date('2026-11-11T18:04:30.000Z'),
      ),
    );

    expect(text).toBe(
      [
        'Physalis backup: all up to date',
        'Last backup: 2026-11-11 14:30, ok, 12.3 MB',
        'Last restore drill: 2026-11-01 02:00, ok',
        'Destination: S3',
        'Destination validation: approved at 2026-11-10 09:00',
        'Backup service: active, last signal at 2026-11-11 15:04',
        '',
      ].join('\n'),
    );
  });

  it('[ops:status-format] new installation: never made a backup, the destination was not validated and the service never gave a sign of life; each reason of the warning on its own line', () => {
    const text = formatStatus(
      state(
        {
          evaluation: { level: 'warning', reasons: ['no_backup_yet', 'no_restore_drill_yet', 'service_stopped', 'destination_not_validated'] },
        },
        null,
      ),
    );

    expect(text).toBe(
      [
        'Physalis backup: warning',
        '  - no successful backup yet',
        '  - no restore drill yet',
        '  - the backup service is stopped (no signal for more than 5 minutes)',
        '  - access to the destination is not validated',
        'Last backup: never',
        'Last restore drill: never',
        'Destination: folder',
        'Destination validation: never requested',
        'Backup service: never gave a sign of life',
        '',
      ].join('\n'),
    );
  });

  it('[ops:status-format] error: the failure shows the code, the run in progress appears as such, and the failed validation carries the date and the code', () => {
    const text = formatStatus(
      state(
        {
          evaluation: { level: 'error', reasons: ['backup_overdue', 'last_backup_failed', 'restore_drill_overdue', 'last_restore_drill_failed'] },
          lastBackup: { status: 'failed', startedAt: '2026-11-11T03:00:00.000Z', finishedAt: '2026-11-11T03:01:00.000Z', sizeBytes: null, destinationKind: 'folder', errorCode: 'folder_unavailable' },
          lastRestoreDrill: { status: 'running', startedAt: '2026-11-11T04:00:00.000Z', finishedAt: null, sizeBytes: null, destinationKind: 'folder', errorCode: null },
          validation: { status: 'failed', requestedAt: '2026-11-10T11:59:00.000Z', validatedAt: '2026-11-10T12:00:00.000Z', errorCode: 'invalid_credentials' },
          serviceActive: false,
        },
        new Date('2026-11-11T05:00:00.000Z'),
      ),
    );

    expect(text).toBe(
      [
        'Physalis backup: error',
        '  - the last successful backup is more than 36 hours old',
        '  - the last backup attempt failed',
        '  - the last restore drill is more than 35 days old',
        '  - the last restore drill failed',
        'Last backup: 2026-11-11 00:00, failed (folder_unavailable)',
        'Last restore drill: 2026-11-11 01:00, running',
        'Destination: folder',
        'Destination validation: rejected at 2026-11-10 09:00 (invalid_credentials)',
        'Backup service: stopped, last signal at 2026-11-11 02:00',
        '',
      ].join('\n'),
    );
  });

  it('[ops:status-format] the requested validation still waiting for the service', () => {
    const text = formatStatus(state({ validation: { status: 'pending', requestedAt: '2026-11-10T11:59:00.000Z', validatedAt: null, errorCode: null } }, null));

    expect(text).toContain('Destination validation: requested, waiting for the service\n');
  });

  it('[ops:status-format] the time zone is an argument: the same instant in another time zone gives another hour, without changing the format', () => {
    const text = formatStatus(state({ lastBackup: ok('2026-11-11T17:30:00.000Z', 1) }, null), 'UTC');

    expect(text).toContain('Last backup: 2026-11-11 17:30, ok, 1 bytes\n');
  });
});
