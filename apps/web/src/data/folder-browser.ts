import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { createFolderBrowser, type LoadFolder } from '../api/workflows/backup-folder-browser';
import type { BackupFolderBrowser } from './hook-types';

export function useFolderBrowser(load: LoadFolder, onFailure: (error: unknown) => void): BackupFolderBrowser {
  const browser = useMemo(() => createFolderBrowser(load, onFailure), [load, onFailure]);
  const state = useSyncExternalStore(browser.subscribe, browser.getState);
  useEffect(
    () => () => {
      browser.stop();
    },
    [browser],
  );
  return useMemo(() => ({ state, browse: browser.browse }), [state, browser]);
}
