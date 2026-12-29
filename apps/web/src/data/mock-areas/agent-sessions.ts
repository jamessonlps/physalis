import type { AgentSession, Connection, UndoImportItem } from '@physalis/ui';
import { useCallback, useMemo, useState } from 'react';

import { sessionChanges, sessionsOf, sessionView, tokensOf, sessionOf, undoItems } from './selectors/sessions';
import * as store from './engine/store';
import type { QueryResult, SessionDetail, SessionMutations, SessionPeriods, DataHooks, WriteResult, UndoResult } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, wait, SIMULATED_LATENCY_MS } from './shared';

const UNDO_LATENCY_MS = 500;

export function buildSessionMutations(): SessionMutations {
  return {
    hide: store.hideSession,
    undo: async (sessionId): Promise<UndoResult> => {
      await wait(UNDO_LATENCY_MS);
      return { ok: true, changed: store.applyUndo(sessionId), kept: 0, docTextSoon: false };
    },
    previewUndo: async (sessionId): Promise<WriteResult> => {
      const state = store.getState();
      if (!state.sessions.some((session) => session.id === sessionId)) return { ok: false, reason: 'not-found' };
      if (state.simulation.slow) await wait(SIMULATED_LATENCY_MS);
      return { ok: true };
    },
  };
}

function useAgentSession(): {
  session: AgentSession | null;
  hidden: boolean;
  undoItems: UndoImportItem[];
  undone: boolean;
} {
  const state = useAppState();
  return useMemo(() => {
    const id = state.bannerSessionId;
    const record = state.sessions.find((item) => item.id === id);
    return {
      session: sessionOf(state),
      hidden: state.sessionHidden,
      undoItems: id ? undoItems(state, id) : [],
      undone: record?.undone ?? false,
    };
  }, [state]);
}

const PERIODS_PAGE_SIZE = 20;

function useSessions(connectionId: string | null): QueryResult<SessionPeriods> {
  const state = useAppState();
  const pending = useSimulatedPending(`periods:${connectionId ?? ''}`, state.simulation.slow);
  const [shown, setShown] = useState(PERIODS_PAGE_SIZE);
  const all = useMemo(() => (connectionId === null ? [] : sessionsOf(state, connectionId)), [state, connectionId]);
  const load = useCallback(() => {
    setShown((count) => count + PERIODS_PAGE_SIZE);
  }, []);
  const data = useMemo(
    () => ({ periods: all.slice(0, shown), more: { hasMore: all.length > shown, loading: false, failed: false, load } }),
    [all, shown, load],
  );
  if (state.simulation.listError) return failure("Couldn't load the periods.");
  return pending ? PENDING : success(data);
}

function useSessionDetail(sessionId: string): QueryResult<SessionDetail | null> {
  const state = useAppState();
  const pending = useSimulatedPending(`session:${sessionId}`, state.simulation.slow);
  const data = useMemo(() => {
    const record = state.sessions.find((item) => item.id === sessionId);
    if (!record) return null;
    return {
      session: sessionView(state, record),
      changes: sessionChanges(state, sessionId),
      undoItems: undoItems(state, sessionId),
      undone: record.undone,
    };
  }, [state, sessionId]);
  if (state.simulation.listError) return failure("Couldn't load the period.");
  return pending ? PENDING : success(data);
}

function useSessionConnectionId(sessionId: string): QueryResult<string | null> {
  const state = useAppState();
  const pending = useSimulatedPending(`connection-period:${sessionId}`, state.simulation.slow);
  const connectionId = useMemo(() => state.sessions.find((item) => item.id === sessionId)?.connectionId ?? null, [state, sessionId]);
  if (state.simulation.listError) return failure("Couldn't load the period.");
  return pending ? PENDING : success(connectionId);
}

function useConnections(): QueryResult<Connection[]> {
  const state = useAppState();
  const pending = useSimulatedPending('connections', state.simulation.slow);
  const data = useMemo(() => tokensOf(state), [state]);
  if (state.simulation.listError) return failure("Couldn't load connections.");
  return pending ? PENDING : success(data);
}

function useSessionMutations(): SessionMutations {
  return useMemo(buildSessionMutations, []);
}

export const agentSessionHooks: Pick<
  DataHooks,
  'useAgentSession' | 'useSessions' | 'useSessionDetail' | 'useSessionConnectionId' | 'useConnections' | 'useSessionMutations'
> = {
  useAgentSession,
  useSessions,
  useSessionDetail,
  useSessionConnectionId,
  useConnections,
  useSessionMutations,
};
