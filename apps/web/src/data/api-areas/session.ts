import { m } from '@physalis/i18n';
import type { Actor, PrototypeSimulation } from '@physalis/ui';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { actorDirectory } from '../../api/mappers/actors';
import { checkHealth, login, logout } from '../../api/endpoints/session';
import { currentUserOf } from '../../api/mappers/session';
import { signInFailureOf } from '../../api/presenters/session';
import { alreadySignedOut } from '../../api/workflows/session';
import { docSessions } from '../doc-sessions';
import type { DataHooks } from '../hook-types';
import { meQuery } from '../session';
import { api } from '../source';
import { resetChat } from './chat';
import {
  NONE,
  noop,
  PENDING,
  readClock,
  subscribeClock,
  success,
  tickClock,
  toQueryResult,
  useActorsQuery,
  useMe,
  useSelfActorId,
} from './shared';

const FALLBACK_USER: Actor = { id: 'you', name: m.activity.currentUser, kind: 'human', isCurrentUser: true };

const NO_SIMULATION: PrototypeSimulation = {
  slow: false,
  degradedSearch: false,
  listError: false,
  loadMoreError: false,
  uploadFails: false,
  aiError: false,
  agentEditsDocs: false,
};

export async function signOutWith(queryClient: QueryClient): Promise<'ok' | 'unavailable'> {
  try {
    await logout(api);
  } catch (error) {
    if (!alreadySignedOut(error)) return 'unavailable';
  }
  resetChat();
  docSessions.closeAll();
  queryClient.removeQueries();
  return 'ok';
}

export const sessionHooks: Pick<
  DataHooks,
  | 'useClock'
  | 'useClockTicker'
  | 'useAuth'
  | 'useServerCheck'
  | 'useCurrentUser'
  | 'useAccount'
  | 'usePeople'
  | 'useAgents'
  | 'useRetry'
  | 'useSimulation'
  | 'useResetData'
> = {
  useClock: () => useSyncExternalStore(subscribeClock, readClock, readClock),
  useClockTicker: () => {
    useEffect(() => {
      const timer = window.setInterval(() => {
        tickClock();
      }, 30_000);
      return () => {
        window.clearInterval(timer);
      };
    }, []);
  },

  useAuth: () => {
    const queryClient = useQueryClient();
    return useMemo(
      () => ({
        signIn: async (credentials) => {
          try {
            await login(api, credentials);
          } catch (error) {
            return signInFailureOf(error);
          }
          queryClient.removeQueries();
          try {
            const me = await queryClient.query(meQuery);
            return { kind: 'ok', userName: currentUserOf(me).name };
          } catch {
            return { kind: 'unavailable' };
          }
        },
        signOut: () => signOutWith(queryClient),
      }),
      [queryClient],
    );
  },
  useServerCheck: () => useCallback(() => checkHealth(api), []),
  useCurrentUser: () => {
    const me = useMe();
    return useMemo(() => (me.data ? currentUserOf(me.data) : FALLBACK_USER), [me.data]);
  },
  useAccount: () => {
    const me = useMe();
    const account = useMemo(
      () => (me.data ? { name: currentUserOf(me.data).name, email: me.data.user.email, timeZone: me.data.user.timezone, locale: me.data.user.locale } : undefined),
      [me.data],
    );
    const result = toQueryResult(me);
    return account === undefined ? (result.status === 'error' ? result : PENDING) : success(account);
  },
  usePeople: () => {
    const me = useMe();
    const actors = useActorsQuery();
    const selfActorId = useSelfActorId();
    return useMemo(() => {
      if (actors.data) return actorDirectory(actors.data.items, selfActorId).all;
      return me.data ? [currentUserOf(me.data)] : NONE;
    }, [actors.data, me.data, selfActorId]);
  },
  useAgents: () => {
    const actors = useActorsQuery();
    return useMemo(() => (actors.data ? actorDirectory(actors.data.items, null).all.filter((actor) => actor.kind === 'agent') : NONE), [actors.data]);
  },
  useRetry: () => {
    const queryClient = useQueryClient();
    return useCallback(() => {
      void queryClient.refetchQueries({ predicate: (query) => query.state.status === 'error' });
    }, [queryClient]);
  },
  useSimulation: () => [NO_SIMULATION, noop],
  useResetData: () => noop,
};
