import type { ListViewOptions } from '@physalis/ui';

export interface ViewDrafts {
  get: (listId: string, viewId: string) => ListViewOptions | undefined;
  change: (listId: string, viewId: string, base: ListViewOptions, patch: Partial<ListViewOptions>) => void;
  discard: (listId: string, viewId: string) => void;
  subscribe: (listener: () => void) => () => void;
}

export function draftKey(listId: string, viewId: string): string {
  return `${listId}:${viewId}`;
}

export function createViewDrafts(): ViewDrafts {
  const drafts = new Map<string, ListViewOptions>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    get: (listId, viewId) => drafts.get(draftKey(listId, viewId)),
    change: (listId, viewId, base, patch) => {
      const key = draftKey(listId, viewId);
      drafts.set(key, { ...(drafts.get(key) ?? base), ...patch });
      notify();
    },
    discard: (listId, viewId) => {
      if (drafts.delete(draftKey(listId, viewId))) notify();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const viewDrafts: ViewDrafts = createViewDrafts();
