import type { Actor, DocVersionCompareMode, DocVersionDetail } from '@physalis/ui';
import { useMemo, useSyncExternalStore } from 'react';

import type { DataHooks, DocVersionActions, DocVersionsData, QueryResult } from '../hook-types';
import { detailOf, entriesOf, restoreIn, type MockDocVersion } from './doc-versions-sim';
import { seedVersions, type SeedUndoneSession } from './seed/doc-versions';
import * as store from './engine/store';
import { docByIdOrRef } from './selectors/docs';
import type { AppState } from './engine/types';
import { failure, PENDING, settle, success, useAppState, useSimulatedPending } from './shared';

const histories = new Map<string, readonly MockDocVersion[]>();
const listeners = new Set<() => void>();
let revision = 0;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readRevision() {
  return revision;
}

function actorLookup(state: AppState) {
  return (id: string): Actor => {
    const actor = state.actors[id] ?? { id, name: 'Someone', kind: 'human' as const };
    return id === state.currentActorId ? { ...actor, isCurrentUser: true } : actor;
  };
}

export const UNDONE_SESSION_DOC = 'doc-search';
export const UNDONE_SESSION: SeedUndoneSession = { name: 'Review of decisions', agentId: 'a-claude' };

function historyOf(state: AppState, docId: string): readonly MockDocVersion[] {
  const doc = docByIdOrRef(state, docId);
  if (doc === undefined) return [];
  const known = histories.get(doc.id);
  if (known !== undefined) return known;
  const versions = seedVersions(doc, state.actors[doc.updatedBy]?.kind === 'agent', doc.id === UNDONE_SESSION_DOC ? UNDONE_SESSION : null);
  histories.set(doc.id, versions);
  return versions;
}

function useHistoryRevision() {
  return useSyncExternalStore(subscribe, readRevision, readRevision);
}

function useDocVersions(ref: string, enabled: boolean): QueryResult<DocVersionsData> {
  const state = useAppState();
  const changed = useHistoryRevision();
  const pending = useSimulatedPending(`doc-versions:${ref}`, state.simulation.slow);
  const data = useMemo((): DocVersionsData => {
    const versions = historyOf(state, ref);
    return {
      entries: entriesOf(versions, actorLookup(state)),
      current: versions.at(-1)?.id ?? null,
      hasMore: false,
      loadingMore: false,
      loadMore: () => undefined,
    };
  }, [state, ref, changed]);
  if (!enabled) return PENDING;
  if (state.simulation.listError) return failure("Couldn't load history.");
  return pending ? PENDING : success(data);
}

function useDocVersion(ref: string, versionId: string | null, compare: DocVersionCompareMode): QueryResult<DocVersionDetail | null> {
  const state = useAppState();
  const changed = useHistoryRevision();
  const data = useMemo(
    () => (versionId === null ? null : detailOf(historyOf(state, ref), versionId, compare, actorLookup(state))),
    [state, ref, versionId, compare, changed],
  );
  if (versionId === null) return PENDING;
  return success(data);
}

function useDocVersionActions(ref: string): DocVersionActions {
  return useMemo(
    () => ({
      restore: (input) =>
        settle(() => {
          const state = store.getState();
          const result = restoreIn(historyOf(state, ref), input, { actorId: state.currentActorId, now: state.now });
          const contentMd = result.contentMd;
          if (contentMd === null) return result.outcome;
          const docId = docByIdOrRef(state, ref)?.id ?? ref;
          histories.set(docId, result.versions);
          revision += 1;
          store.mutate((current) => ({
            ...current,
            docs: current.docs.map((doc) => (doc.id === docId ? { ...doc, contentMd, updatedBy: current.currentActorId, updatedAt: current.now } : doc)),
          }));
          for (const listener of listeners) listener();
          return result.outcome;
        }),
    }),
    [ref],
  );
}

export const docVersionHooks: Pick<DataHooks, 'useDocVersions' | 'useDocVersion' | 'useDocVersionActions'> = {
  useDocVersions,
  useDocVersion,
  useDocVersionActions,
};
