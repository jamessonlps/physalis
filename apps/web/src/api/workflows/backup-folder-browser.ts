import type { BackupFolderListing } from '@physalis/contracts';
import type { FolderBrowserState } from '@physalis/ui';

import { isApiError } from '../core/errors';
import { FOLDER_BROWSER_TEXT, folderBrowserMessage } from '../presenters/backup-folder-browser';

export type LoadFolder = (path: string, signal: AbortSignal) => Promise<BackupFolderListing | null>;

export interface FolderBrowser {
  getState: () => FolderBrowserState;
  subscribe: (listener: () => void) => () => void;
  browse: (path: string) => void;
  stop: () => void;
}

const IDLE: FolderBrowserState = { status: 'idle' };

export function createFolderBrowser(load: LoadFolder, onFailure: (error: unknown) => void): FolderBrowser {
  let state: FolderBrowserState = IDLE;
  let latest = 0;
  let controller: AbortController | null = null;
  const listeners = new Set<() => void>();

  function set(next: FolderBrowserState) {
    state = next;
    for (const listener of listeners) listener();
  }

  function cancel() {
    latest += 1;
    controller?.abort();
    controller = null;
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    browse: (path) => {
      cancel();
      const mine = latest;
      const own = new AbortController();
      controller = own;
      set({ status: 'loading', path });
      new Promise<BackupFolderListing | null>((resolve) => {
        resolve(load(path, own.signal));
      }).then(
        (listing) => {
          if (mine !== latest) return;
          set(listing === null ? { status: 'error', path, message: FOLDER_BROWSER_TEXT.noRoot } : { status: 'ready', listing });
        },
        (error: unknown) => {
          if (mine !== latest) return;
          set({ status: 'error', path, message: folderBrowserMessage(error) });
          if (isApiError(error) && error.kind === 'unauthenticated') onFailure(error);
        },
      );
    },
    stop: () => {
      cancel();
      if (state.status !== 'idle') set(IDLE);
    },
  };
}
