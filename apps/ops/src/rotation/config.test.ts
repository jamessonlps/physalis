import { describe, expect, it } from 'vitest';
import { assertDistinctKeys, readOpsConfig, readRotateConfig } from '../config.ts';
import { ConfigError } from '../errors.ts';

const SECRET = 'password-that-never-leaves-in-a-message';
const BASE = {
  DATABASE_URL: `postgres://physalis:${SECRET}@db.internal:5433/physalis`,
  BACKUP_MASTER_KEY_FILE: '/run/secrets/master-key',
  BACKUP_FOLDER: '/mnt/c/Backups/physalis',
  OPS_WORK_DIR: '/var/lib/physalis-ops',
};
const NEW_KEY_FILE = '/run/physalis/new-master-key';

function failure(work: () => unknown): ConfigError {
  try {
    work();
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[ops:rotation-config] key rotation configuration', () => {
  it('[ops:rotation-config] with the new variable: the readOpsConfig configuration plus the new key path', () => {
    const source = { ...BASE, BACKUP_NEW_MASTER_KEY_FILE: NEW_KEY_FILE };

    expect(readRotateConfig(source)).toEqual({ ...readOpsConfig(source), newMasterKeyFile: NEW_KEY_FILE });
  });

  it('[ops:rotation-config] without the new variable or with a relative path: ConfigError only with names and codes', () => {
    expect(failure(() => readRotateConfig(BASE)).message).toBe('Invalid configuration: BACKUP_NEW_MASTER_KEY_FILE (invalid_type).');
    const relative = failure(() => readRotateConfig({ ...BASE, BACKUP_NEW_MASTER_KEY_FILE: 'new-master-key-relative' })).message;
    expect(relative).toBe('Invalid configuration: BACKUP_NEW_MASTER_KEY_FILE (custom).');
    expect(relative).not.toContain('new-master-key-relative');
    const both = failure(() => readRotateConfig({ BACKUP_NEW_MASTER_KEY_FILE: 'relative', DATABASE_URL: `postgres://physalis:${SECRET}@db/` })).message;
    expect(both).toBe(
      'Invalid configuration: DATABASE_URL (custom), BACKUP_MASTER_KEY_FILE (invalid_type), OPS_WORK_DIR (invalid_type), BACKUP_FOLDER (invalid_type), BACKUP_NEW_MASTER_KEY_FILE (custom).',
    );
    expect(both).not.toContain(SECRET);
  });
});

describe('[ops:rotation-distinct-keys] the new key is a different one', () => {
  it('[ops:rotation-distinct-keys] the new key with the same id as the old one is refused without showing the key or the id', () => {
    const error = failure(() => {
      assertDistinctKeys('0a1b2c3d', '0a1b2c3d');
    });

    expect(error.message).toContain('BACKUP_NEW_MASTER_KEY_FILE');
    expect(error.message).not.toContain('0a1b2c3d');
    expect(() => {
      assertDistinctKeys('0a1b2c3d', 'ffeeddcc');
    }).not.toThrow();
  });
});
