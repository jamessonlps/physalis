import { useCallback, useMemo, useState } from 'react';

import type { DocReferenceActions, MentionCandidates, ReferencesData, TaskDocActions, DataHooks, QueryResult } from '../hook-types';
import * as docLinks from './engine/doc-links';
import { docReferenceRows, mentionCandidatesOf, REFERENCES_PAGE, taskDocRows } from './selectors/references';
import { failure, PENDING, settle, success, useAppState, useSimulatedPending } from './shared';

function usePages(key: string): { pages: number; more: () => void } {
  const [state, setState] = useState<{ key: string; pages: number }>({ key, pages: 1 });
  const pages = state.key === key ? state.pages : 1;
  const more = useCallback(() => {
    setState({ key, pages: pages + 1 });
  }, [key, pages]);
  return { pages, more };
}

function dataOf(all: ReturnType<typeof taskDocRows>, pages: number, more: () => void): ReferencesData | null {
  if (all === null) return null;
  const items = all.all.slice(0, pages * REFERENCES_PAGE);
  const titles: Record<string, string> = {};
  for (const row of items) if (row.kind === 'doc' && row.title.trim() !== '') titles[row.ref] = row.title;
  return { items, total: all.all.length, hasMore: items.length < all.all.length, loadingMore: false, loadMore: more, titles };
}

const EMPTY: ReferencesData = { items: [], total: 0, hasMore: false, loadingMore: false, loadMore: () => undefined, titles: {} };

function useTaskDocs(taskRef: string | undefined): QueryResult<ReferencesData> {
  const state = useAppState();
  const pending = useSimulatedPending(`task-docs:${taskRef ?? ''}`, state.simulation.slow);
  const { pages, more } = usePages(taskRef ?? '');
  const rows = useMemo(() => (taskRef === undefined ? null : taskDocRows(state, taskRef)), [state, taskRef]);
  const data = useMemo(() => dataOf(rows, pages, more), [rows, pages, more]);
  if (taskRef === undefined || pending) return PENDING;
  if (state.simulation.listError) return failure("Couldn't load docs.");
  return success(data ?? EMPTY);
}

function useDocReferences(docRef: string): QueryResult<ReferencesData> {
  const state = useAppState();
  const pending = useSimulatedPending(`doc-references:${docRef}`, state.simulation.slow);
  const { pages, more } = usePages(docRef);
  const rows = useMemo(() => docReferenceRows(state, docRef), [state, docRef]);
  const data = useMemo(() => dataOf(rows, pages, more), [rows, pages, more]);
  if (pending) return PENDING;
  if (state.simulation.listError) return failure("Couldn't load the references.");
  return success(data ?? EMPTY);
}

function useMentionCandidates(query: string | null, kinds: readonly ('task' | 'doc')[]): MentionCandidates {
  const state = useAppState();
  const kindsKey = kinds.join(',');
  return useMemo(() => {
    if (query === null) return { options: [], targets: [], loading: false, error: false, retry: () => undefined };
    const wanted = kindsKey.split(',').filter((kind): kind is 'task' | 'doc' => kind === 'task' || kind === 'doc');
    return { ...mentionCandidatesOf(state, query, wanted), loading: false, error: false, retry: () => undefined };
  }, [state, query, kindsKey]);
}

function useTaskDocActions(taskId: string | undefined): TaskDocActions {
  return useMemo(
    () => ({
      link: (docRef) => settle(() => (taskId === undefined ? 'missing' : docLinks.linkDocToTask(taskId, docRef))),
      unlink: (linkId) => settle(() => docLinks.unlinkDoc(linkId)),
    }),
    [taskId],
  );
}

function useDocReferenceActions(docRef: string): DocReferenceActions {
  return useMemo(
    () => ({
      linkTask: (taskRef) => settle(() => docLinks.linkTaskToDoc(docRef, taskRef)),
      unlinkTask: (_taskRef, linkId) => settle(() => docLinks.unlinkDoc(linkId)),
    }),
    [docRef],
  );
}

export const itemReferenceHooks: Pick<
  DataHooks,
  'useTaskDocs' | 'useTaskDocActions' | 'useDocReferences' | 'useDocReferenceActions' | 'useMentionCandidates'
> = { useTaskDocs, useTaskDocActions, useDocReferences, useDocReferenceActions, useMentionCandidates };
