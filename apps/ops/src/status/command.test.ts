import type { BackupStateForOps } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { runStatus } from './command.ts';

const STATE: BackupStateForOps = {
  overview: {
    evaluation: { level: 'ok', reasons: [] },
    lastBackup: null,
    lastRestoreDrill: null,
    destination: { kind: 'folder', path: '' },
    validation: { status: 'never', requestedAt: null, validatedAt: null, errorCode: null },
    serviceActive: false,
  },
  heartbeatAt: null,
  backup: { lastOkAt: null, lastFinished: null },
  restoreDrill: { lastOkAt: null, lastFinished: null },
};

describe('status command', () => {
  it('[ops:status-format] prints the state read and exits with 0, even with a warning: the warning is information, not a command failure', async () => {
    const printed: string[] = [];

    const code = await runStatus({
      readState: () => Promise.resolve({ ...STATE, overview: { ...STATE.overview, evaluation: { level: 'error', reasons: ['last_backup_failed'] } } }),
      print: (text) => printed.push(text),
    });

    expect(code).toBe(0);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain('Physalis backup: error\n  - the last backup attempt failed\n');
  });
});
