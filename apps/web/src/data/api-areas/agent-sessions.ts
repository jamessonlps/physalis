import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { fetchSession, fetchSessionsPage } from '../../api/endpoints/agent-sessions';
import { firstPageOnly, hasOpenSession, nextPeriodsPageOf, toAgentSession, toAgentSessions, type SessionContext } from '../../api/mappers/agent-sessions';
import { fetchConnections } from '../../api/endpoints/connections';
import { toConnections } from '../../api/mappers/connections';
import { keysAffectedByUndo, queryKeys } from '../../api/query-keys/index';
import { fetchSessionWritesPage } from '../../api/endpoints/session-writes';
import { nextWritesPageOf, sessionTotalsOf, toSessionChanges } from '../../api/mappers/session-writes';
import type { SessionWritesContext } from '../../api/presenters/session-writes';
import { currentUserOf } from '../../api/mappers/session';
import { applyUndo, fetchUndoPreview } from '../../api/endpoints/undo';
import { toUndoItems, toUndoOutcome, undoableCount } from '../../api/mappers/undo';
import { isUndone } from '../../api/workflows/undo';
import type { DataHooks, SessionDetail, SessionPeriods, UndoResult, WriteResult } from '../hook-types';
import { api } from '../source';
import {
  combine,
  EMPTY_ITEM,
  failureOf,
  FIRST_PAGE,
  NONE,
  noop,
  requireWorkspace,
  success,
  useActiveWorkspaceId,
  useHierarchyQuery,
  useInvalidate,
  useMe,
  useSelfActorId,
  useTaskContext,
} from './shared';

function useSessionContext(): SessionContext {
  const me = useMe();
  const self = useMemo(() => (me.data ? { userId: me.data.user.id, actor: currentUserOf(me.data) } : null), [me.data]);
  return useMemo(() => ({ self }), [self]);
}

const SESSION_POLL_MS = 5_000;

const CONNECTIONS_POLL_OPEN_MS = 5_000;
const CONNECTIONS_POLL_IDLE_MS = 30_000;

const NO_PERIODS: SessionPeriods = { periods: [], more: { hasMore: false, loading: false, failed: false, load: noop } };

const NO_AGENT_SESSION = { session: null, hidden: false, undoItems: NONE, undone: false };

export const agentSessionHooks: Pick<
  DataHooks,
  'useAgentSession' | 'useSessions' | 'useSessionDetail' | 'useSessionConnectionId' | 'useConnections' | 'useSessionMutations'
> = {
  useAgentSession: () => NO_AGENT_SESSION,
  useSessions: (connectionId) => {
    const workspaceId = useActiveWorkspaceId();
    const context = useSessionContext();
    const sessions = useInfiniteQuery({
      queryKey: queryKeys.connectionSessions(workspaceId ?? '', connectionId ?? ''),
      queryFn:
        workspaceId === null || connectionId === null
          ? skipToken
          : ({ pageParam, signal }) => fetchSessionsPage(api, workspaceId, connectionId, pageParam, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: nextPeriodsPageOf,
      refetchInterval: (query) => (hasOpenSession(query.state.data?.pages[0]?.items) ? SESSION_POLL_MS : false),
    });
    const { fetchNextPage } = sessions;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const data = useMemo(
      () =>
        sessions.data
          ? {
              periods: toAgentSessions(sessions.data.pages, context),
              more: { hasMore: sessions.hasNextPage, loading: sessions.isFetchingNextPage, failed: sessions.isFetchNextPageError, load },
            }
          : null,
      [sessions.data, sessions.hasNextPage, sessions.isFetchingNextPage, sessions.isFetchNextPageError, context, load],
    );
    if (connectionId === null) return success(NO_PERIODS);
    return data === null ? combine([sessions], () => NO_PERIODS) : success(data);
  },
  useSessionDetail: (sessionId) => {
    const workspaceId = useActiveWorkspaceId();
    const context = useSessionContext();
    const hierarchy = useHierarchyQuery();
    const { context: taskContext, results: taskResults } = useTaskContext();
    const session = useQuery({
      queryKey: queryKeys.agentSession(workspaceId ?? '', sessionId),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchSession(api, workspaceId, sessionId, signal),
      refetchInterval: (query) => (query.state.data?.state === 'open' ? SESSION_POLL_MS : false),
    });
    const preview = useQuery({
      queryKey: queryKeys.undoPreview(workspaceId ?? '', sessionId),
      queryFn: workspaceId === null || !session.data ? skipToken : ({ signal }) => fetchUndoPreview(api, workspaceId, sessionId, signal),
      refetchInterval: session.data?.state === 'open' ? SESSION_POLL_MS : false,
    });
    const writes = useInfiniteQuery({
      queryKey: queryKeys.sessionWrites(workspaceId ?? '', sessionId),
      queryFn:
        workspaceId === null || !session.data
          ? skipToken
          : ({ pageParam, signal }) => fetchSessionWritesPage(api, workspaceId, sessionId, pageParam, signal),
      initialPageParam: FIRST_PAGE,
      getNextPageParam: nextWritesPageOf,
      refetchInterval: session.data?.state === 'open' ? SESSION_POLL_MS : false,
    });
    const { fetchNextPage } = writes;
    const load = useCallback(() => {
      void fetchNextPage();
    }, [fetchNextPage]);
    const writesContext = useMemo((): SessionWritesContext | null => (taskContext && hierarchy.data ? { ...taskContext, hierarchy: hierarchy.data } : null), [taskContext, hierarchy.data]);
    const detail = useMemo((): SessionDetail | null => {
      if (!session.data || !preview.data || !writes.data || !writesContext) return null;
      return {
        session: toAgentSession(session.data, context),
        changes: toSessionChanges(writes.data.pages, writesContext),
        undoItems: toUndoItems(preview.data),
        undone: isUndone(preview.data),
        undoAvailable: undoableCount(preview.data) > 0,
        totals: sessionTotalsOf(writes.data.pages),
        moreChanges: { hasMore: writes.hasNextPage, loading: writes.isFetchingNextPage, failed: writes.isFetchNextPageError, load },
      };
    }, [session.data, context, preview.data, writes.data, writes.hasNextPage, writes.isFetchingNextPage, writes.isFetchNextPageError, writesContext, load]);
    if (session.data === null) return EMPTY_ITEM;
    return detail === null ? combine([session, preview, writes, hierarchy, ...taskResults], () => null) : success<SessionDetail | null>(detail);
  },
  useSessionConnectionId: (sessionId) => {
    const workspaceId = useActiveWorkspaceId();
    const session = useQuery({
      queryKey: queryKeys.agentSession(workspaceId ?? '', sessionId),
      queryFn: workspaceId === null || sessionId === '' ? skipToken : ({ signal }) => fetchSession(api, workspaceId, sessionId, signal),
    });
    return combine([session], () => session.data?.connectionId ?? null);
  },
  useConnections: () => {
    const workspaceId = useActiveWorkspaceId();
    const hierarchy = useHierarchyQuery();
    const selfActorId = useSelfActorId();
    const connections = useQuery({
      queryKey: queryKeys.connections(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchConnections(api, workspaceId, signal),
      refetchInterval: (query) => (query.state.data?.items.some((item) => item.openPeriod !== null) ? CONNECTIONS_POLL_OPEN_MS : CONNECTIONS_POLL_IDLE_MS),
    });
    const data = useMemo(
      () => (connections.data && hierarchy.data ? toConnections(connections.data, hierarchy.data, selfActorId) : null),
      [connections.data, hierarchy.data, selfActorId],
    );
    return data === null ? combine([connections, hierarchy], () => NONE) : success(data);
  },
  useSessionMutations: () => {
    const workspaceId = useActiveWorkspaceId();
    const queryClient = useQueryClient();
    const invalidateUndo = useInvalidate(keysAffectedByUndo);
    const { mutateAsync: undo } = useMutation({
      mutationFn: (sessionId: string) => applyUndo(api, requireWorkspace(workspaceId), sessionId),
      onSettled: () => {
        if (workspaceId !== null) queryClient.setQueriesData({ queryKey: queryKeys.connectionSessionsAll(workspaceId) }, firstPageOnly);
        return invalidateUndo();
      },
    });
    return useMemo(
      () => ({
        hide: noop,
        undo: async (sessionId: string): Promise<UndoResult> => {
          try {
            return { ok: true, ...toUndoOutcome(await undo(sessionId)) };
          } catch (error) {
            return failureOf(error);
          }
        },
        previewUndo: async (sessionId: string): Promise<WriteResult> => {
          try {
            const id = requireWorkspace(workspaceId);
            await queryClient.query({
              queryKey: queryKeys.undoPreview(id, sessionId),
              queryFn: ({ signal }) => fetchUndoPreview(api, id, sessionId, signal),
              staleTime: 0,
            });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      }),
      [undo, queryClient, workspaceId],
    );
  },
};
