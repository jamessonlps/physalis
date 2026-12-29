import type { MoveDestination } from '@physalis/ui';
import { useMemo } from 'react';

import { archivedItemsOf, archivedMatching, moveDestinationsOf, moveSubjectsOf, parentCandidatesOf } from './selectors/organize';
import * as organize from './engine/organize';
import * as store from './engine/store';
import type { MoveSelection } from '../../api/mappers/organize';
import type { ArchivedData, ParentCandidatesData, OrganizeMutations, QueryResult, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildOrganizeMutations(): OrganizeMutations {
  return {
    bulkChange: (items, change) => settle(() => organize.bulkChange(items, change)),
    undoBulkChange: (steps) => settle(() => organize.undoBulkChange(steps)),
    archive: (items) => settle(() => organize.archiveTasks(items.map((item) => item.id))),
    restore: (ids) => settle(() => organize.restoreTasks(ids)),
    move: (items, request) =>
      settle(() =>
        organize.moveTasks(
          items.map((item) => item.taskId),
          request,
        ),
      ),
    undoMove: (steps) => settle(() => organize.undoMove(steps)),
    setParent: (task, parentRef, expectedRevision) =>
      settle(() => {
        const parent = parentRef === null ? undefined : Object.values(store.getState().tasks).find((item) => item.ref === parentRef);
        return organize.setParent(task.id, parent?.id ?? null, expectedRevision);
      }),
    approvePlan: (planId) => settle(() => organize.approvePlan(planId)),
    rejectPlan: (planId) => settle(() => organize.rejectPlan(planId)),
  };
}

function useArchived(query: string): QueryResult<ArchivedData> {
  const state = useAppState();
  const pending = useSimulatedPending('archived', state.simulation.slow);
  const data = useMemo((): ArchivedData => {
    const all = archivedItemsOf(state);
    return { items: archivedMatching(all, query), total: all.length };
  }, [state, query]);
  if (state.simulation.listError) return failure("Archived tasks didn't load.");
  return pending ? PENDING : success(data);
}

function useMoveSubjects(taskIds: string[]): QueryResult<MoveSelection> {
  const state = useAppState();
  const key = taskIds.join(',');
  return useMemo(() => {
    const ids = key === '' ? [] : key.split(',');
    const subjects = moveSubjectsOf(state, ids);
    const items = ids.flatMap((id) => {
      const task = state.tasks[id];
      return task && !task.archived ? [{ taskId: id, expectedRevision: task.revision }] : [];
    });
    return success({ subjects, items });
  }, [state, key]);
}

function useMoveDestinations(): MoveDestination[] {
  const state = useAppState();
  return useMemo(() => moveDestinationsOf(state), [state]);
}

function useParentCandidates(task: { id: string; ref: string; listId: string } | undefined, query: string): QueryResult<ParentCandidatesData> {
  const state = useAppState();
  const taskId = task?.id;
  return useMemo(() => {
    const record = taskId === undefined ? undefined : state.tasks[taskId];
    return success({ items: record ? parentCandidatesOf(state, record, query) : [], loading: false });
  }, [state, taskId, query]);
}

function useOrganizeMutations(): OrganizeMutations {
  return useMemo(buildOrganizeMutations, []);
}

export const organizeHooks: Pick<DataHooks, 'useArchived' | 'useMoveSubjects' | 'useMoveDestinations' | 'useParentCandidates' | 'useOrganizeMutations'> = {
  useArchived,
  useMoveSubjects,
  useMoveDestinations,
  useParentCandidates,
  useOrganizeMutations,
};
