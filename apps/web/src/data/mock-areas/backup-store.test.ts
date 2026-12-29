import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listSimulatedFolder } from './backup-sim';
import { getBackupState, getCreatedFolders, requestBackupValidation, resetBackup, saveBackupDestination } from './backup-store';

describe('backup in simulated mode: the chosen folder', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    resetBackup();
  });
  afterEach(() => {
    resetBackup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('[web:backup-mock] a new subfolder saved now exists for the folder browser, and going back to the sample data forgets it', () => {
    expect(listSimulatedFolder('OneDrive/Backups 2026', getCreatedFolders())).toBeNull();

    expect(saveBackupDestination({ kind: 'folder', path: 'OneDrive/Backups 2026' })).toBeNull();

    expect(getBackupState().destination).toMatchObject({ kind: 'folder', path: 'OneDrive/Backups 2026' });
    expect(listSimulatedFolder('OneDrive/Backups 2026', getCreatedFolders())).not.toBeNull();
    expect(listSimulatedFolder('OneDrive', getCreatedFolders())?.entries.map((entry) => entry.name)).toContain('Backups 2026');

    saveBackupDestination({ kind: 'folder', path: '' });
    requestBackupValidation();
    expect(getCreatedFolders()).toEqual(['OneDrive/Backups 2026']);

    resetBackup();
    expect(getCreatedFolders()).toEqual([]);
  });
});
