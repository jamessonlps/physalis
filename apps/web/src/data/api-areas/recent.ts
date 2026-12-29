import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { browserStorage, forgetRecent, paletteRecentOf, pushRecent, readRecent, recentStorageKey } from '../../api/browser-state/recent';
import type { AppMutations, RecentItem } from '../hook-types';
import { NONE, useActiveWorkspaceId, useHierarchyIndex } from './shared';

let version = 0;
const listeners = new Set<() => void>();

function bump() {
  version += 1;
  for (const listener of listeners) listener();
}

function onStorageEvent(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(recentStorageKey(''))) bump();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorageEvent);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('storage', onStorageEvent);
  };
}

function snapshot() {
  return version;
}

export function useRecentItems() {
  const workspaceId = useActiveWorkspaceId();
  const { index } = useHierarchyIndex();
  const stamp = useSyncExternalStore(subscribe, snapshot);
  return useMemo(
    () => (workspaceId === null ? NONE : paletteRecentOf(readRecent(browserStorage, workspaceId), index)),
    [workspaceId, index, stamp],
  );
}

export function useRecentMutations(): Pick<AppMutations, 'pushRecent' | 'forgetRecent'> {
  const workspaceId = useActiveWorkspaceId();
  const push = useCallback(
    (item: RecentItem) => {
      if (workspaceId !== null && pushRecent(browserStorage, workspaceId, item)) bump();
    },
    [workspaceId],
  );
  const forget = useCallback(
    (ref: string) => {
      if (workspaceId !== null && forgetRecent(browserStorage, workspaceId, ref)) bump();
    },
    [workspaceId],
  );
  return useMemo(() => ({ pushRecent: push, forgetRecent: forget }), [push, forget]);
}
