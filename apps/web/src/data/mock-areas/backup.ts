import type { BackupOverview } from '@physalis/ui';
import { useSyncExternalStore } from 'react';

import { ApiError } from '../../api/core/errors';
import type { LoadFolder } from '../../api/workflows/backup-folder-browser';
import { listSimulatedFolder } from './backup-sim';
import * as backupStore from './backup-store';
import { useFolderBrowser } from '../folder-browser';
import type { BackupActions, BackupFolderBrowser, QueryResult, DataHooks } from '../hook-types';
import { success } from './shared';

function useBackup(): QueryResult<BackupOverview> {
  return success(useSyncExternalStore(backupStore.subscribeBackup, backupStore.getBackupState, backupStore.getBackupState));
}

const BACKUP_ACTIONS: BackupActions = {
  saveDestination: (input) => {
    const refused = backupStore.saveBackupDestination(input);
    return Promise.resolve(refused === null ? { ok: true } : { ok: false, reason: 'invalid', issues: [refused] });
  },
  requestValidation: () => {
    backupStore.requestBackupValidation();
    return Promise.resolve({ ok: true });
  },
};

function useBackupActions(): BackupActions {
  return BACKUP_ACTIONS;
}

const NO_ROUTING = () => undefined;

const loadSimulatedFolder: LoadFolder = (path) => {
  const listing = listSimulatedFolder(path, backupStore.getCreatedFolders());
  if (listing === null) {
    return Promise.reject(new ApiError({ kind: 'not-found', status: 404, traceId: null, issues: [{ path: ['query', 'path'], code: 'folder_not_found' }] }));
  }
  return Promise.resolve(listing);
};

function useBackupFolders(): BackupFolderBrowser {
  return useFolderBrowser(loadSimulatedFolder, NO_ROUTING);
}

export const backupHooks: Pick<DataHooks, 'useBackup' | 'useBackupActions' | 'useBackupFolders'> = {
  useBackup,
  useBackupActions,
  useBackupFolders,
};
