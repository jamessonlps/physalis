import { skipToken, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { fetchActors } from '../../api/endpoints/actors';
import { actorDirectory, selfActorIdOf } from '../../api/mappers/actors';
import { clockOf, onClockTimeZoneChange } from '../../api/core/clock';
import { writeFailureOf } from '../../api/core/errors';
import { fetchHierarchy } from '../../api/endpoints/hierarchy';
import { hierarchyIndex } from '../../api/mappers/hierarchy';
import { queryKeys } from '../../api/query-keys/index';
import { activeWorkspaceOf } from '../../api/mappers/session';
import type { TaskContext } from '../../api/mappers/tasks';
import type { QueryResult, WriteFailureResult } from '../hook-types';
import { meQuery } from '../session';
import { api } from '../source';

export const PENDING = { status: 'pending', data: undefined, error: null } as const;

export function success<T>(data: T): QueryResult<T> {
  return { status: 'success', data, error: null };
}

export function toQueryResult<T>(result: UseQueryResult<T>): QueryResult<T> {
  if (result.status === 'success') return success(result.data);
  if (result.status === 'error') return { status: 'error', data: undefined, error: result.error };
  return PENDING;
}

export function useMe() {
  return useQuery(meQuery);
}

export function useActiveWorkspaceId(): string | null {
  const me = useMe();
  return me.data ? (activeWorkspaceOf(me.data)?.id ?? null) : null;
}

export function useSelfActorId(): string | null {
  const me = useMe();
  return me.data ? selfActorIdOf(me.data) : null;
}

export function combine<T>(results: readonly { status: 'pending' | 'error' | 'success'; error: Error | null }[], build: () => T): QueryResult<T> {
  const failed = results.find((result) => result.status === 'error');
  if (failed?.error) return { status: 'error', data: undefined, error: failed.error };
  if (results.some((result) => result.status !== 'success')) return PENDING;
  return success(build());
}

export function useHierarchyQuery() {
  const workspaceId = useActiveWorkspaceId();
  return useQuery({
    queryKey: queryKeys.hierarchy(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchHierarchy(api, workspaceId, signal),
  });
}

export function useActorsQuery() {
  const workspaceId = useActiveWorkspaceId();
  return useQuery({
    queryKey: queryKeys.actors(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchActors(api, workspaceId, signal),
  });
}

export function useHierarchyIndex() {
  const hierarchy = useHierarchyQuery();
  const index = useMemo(() => (hierarchy.data ? hierarchyIndex(hierarchy.data) : null), [hierarchy.data]);
  return { hierarchy, index };
}

export function useTaskContext(): { context: TaskContext | null; results: UseQueryResult[] } {
  const { hierarchy, index } = useHierarchyIndex();
  const actors = useActorsQuery();
  const selfActorId = useSelfActorId();
  const context = useMemo(
    () => (index && actors.data ? { index, actors: actorDirectory(actors.data.items, selfActorId) } : null),
    [index, actors.data, selfActorId],
  );
  return { context, results: [hierarchy, actors] };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettled(value);
    }, ms);
    return () => {
      window.clearTimeout(timer);
    };
  }, [value, ms]);
  return settled;
}

export const FIRST_PAGE: string | null = null;

export function failureOf(error: unknown): WriteFailureResult {
  return { ok: false, ...writeFailureOf(error) };
}

export function requireWorkspace(workspaceId: string | null): string {
  if (workspaceId === null) throw new Error('No active workspace.');
  return workspaceId;
}

export function useInvalidate(keysOf: (workspaceId: string) => (readonly unknown[])[]) {
  const queryClient = useQueryClient();
  const workspaceId = useActiveWorkspaceId();
  return useCallback(async () => {
    if (workspaceId === null) return;
    await Promise.all(keysOf(workspaceId).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  }, [queryClient, workspaceId, keysOf]);
}

let clock = clockOf(new Date());
const clockListeners = new Set<() => void>();

export function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
  };
}

export function readClock() {
  return clock;
}

export function tickClock() {
  clock = clockOf(new Date());
  for (const listener of clockListeners) listener();
}

onClockTimeZoneChange(tickClock);

export const NONE: never[] = [];
export const noop = () => undefined;
export const EMPTY_LIST = success(NONE);
export const EMPTY_ITEM = success(null);

export const noopAsync = (): Promise<void> => Promise.resolve();
