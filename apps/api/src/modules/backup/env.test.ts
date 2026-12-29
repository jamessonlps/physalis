import { describe, expect, it } from 'vitest';
import { EnvError } from '../../platform/env.ts';
import { backupDepsFromEnv, readBackupEnv } from './env.ts';

describe('backup module environment', () => {
  it('[api:backup-folder-routes] BACKUP_BROWSE_ROOT turns on the folder browser, with the host label or the path itself; empty turns it off; a relative one brings the boot down', () => {
    expect(readBackupEnv({})).toBeUndefined();
    expect(readBackupEnv({ BACKUP_BROWSE_ROOT: '', BACKUP_BROWSE_ROOT_LABEL: '' })).toBeUndefined();
    expect(readBackupEnv({ BACKUP_BROWSE_ROOT: '/backups-root' })).toEqual({ root: '/backups-root', rootLabel: '/backups-root' });
    expect(readBackupEnv({ BACKUP_BROWSE_ROOT: '/backups-root', BACKUP_BROWSE_ROOT_LABEL: '/Users/eu/Physalis/backups' })).toEqual({
      root: '/backups-root',
      rootLabel: '/Users/eu/Physalis/backups',
    });
    expect(() => readBackupEnv({ BACKUP_BROWSE_ROOT: 'backups-root' })).toThrow(/BACKUP_BROWSE_ROOT/);
    expect(() => readBackupEnv({ BACKUP_BROWSE_ROOT: 'backups-root' })).toThrow(EnvError);
  });

  it('builds the backup deps from the environment: the folder browser, and nothing without the root', () => {
    expect(backupDepsFromEnv({})).toEqual({});
    expect(backupDepsFromEnv({ BACKUP_BROWSE_ROOT: '/backups-root', BACKUP_BROWSE_ROOT_LABEL: '/host/backups' }).backupFolders?.rootLabel).toBe('/host/backups');
  });
});
