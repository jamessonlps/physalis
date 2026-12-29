import type { DocDetail, HierarchyTarget } from '@physalis/ui';
import { useMemo } from 'react';

import { archivedDocItemsOf, archivedDocsMatching, docByIdOrRef, docDetailOf, docsOfLocation, locationSegments } from './selectors/docs';
import * as workspace from './engine/workspace';
import * as docTrashStore from './doc-trash-store';
import type { ArchivedDocsData, DocActions, DocsView, QueryResult, DataHooks, CreateNodeResult, WriteResult } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildDocActions(): DocActions {
  return {
    create: (parent, initial) =>
      settle((): CreateNodeResult => {
        const id = workspace.createDoc(parent, initial);
        return id === null ? { ok: false, reason: 'not-found' } : { ok: true, id };
      }),
    rename: (docId, title) =>
      settle((): WriteResult => {
        workspace.renameDoc(docId, title);
        return { ok: true };
      }),
    restore: (ref) => settle(() => workspace.restoreArchivedDoc(ref)),
    archive: (ref) => settle(() => docTrashStore.archiveDoc(ref)),
    delete: (ref) => settle(() => docTrashStore.deleteDoc(ref)),
  };
}

function useArchivedDocs(query: string): QueryResult<ArchivedDocsData> {
  const state = useAppState();
  const pending = useSimulatedPending('archived-docs', state.simulation.slow);
  const data = useMemo((): ArchivedDocsData => {
    const all = archivedDocItemsOf(state);
    return { items: archivedDocsMatching(all, query), total: all.length };
  }, [state, query]);
  if (state.simulation.listError) return failure("Archived docs didn't load.");
  return pending ? PENDING : success(data);
}

function useDocs(location: HierarchyTarget | null): QueryResult<DocsView> {
  const state = useAppState();
  const key = location === null ? 'docs' : `docs:${location.kind}:${location.id}`;
  const pending = useSimulatedPending(key, state.simulation.slow);
  const data = useMemo(
    () => ({ docs: docsOfLocation(state, location), location: locationSegments(state, location) }),
    [state, location],
  );
  if (state.simulation.listError) return failure("Couldn't load docs.");
  return pending ? PENDING : success(data);
}

function useDoc(docId: string): QueryResult<DocDetail | null> {
  const state = useAppState();
  const pending = useSimulatedPending(`doc:${docId}`, state.simulation.slow);
  const data = useMemo(() => {
    const doc = docByIdOrRef(state, docId);
    return doc ? docDetailOf(state, doc) : null;
  }, [state, docId]);
  if (state.simulation.listError) return failure("The doc didn't load.");
  return pending ? PENDING : success(data);
}

function useDocCount(): number {
  return useAppState().docs.length;
}

function useDocActions(): DocActions {
  return useMemo(buildDocActions, []);
}

export const docHooks: Pick<DataHooks, 'useDocs' | 'useDoc' | 'useDocCount' | 'useDocActions' | 'useArchivedDocs'> = {
  useDocs,
  useDoc,
  useDocCount,
  useDocActions,
  useArchivedDocs,
};
