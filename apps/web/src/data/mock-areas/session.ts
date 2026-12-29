import type { Locale } from '@physalis/contracts';
import type { Actor } from '@physalis/ui';
import { useCallback, useEffect, useMemo } from 'react';

import { activeLocale } from '../../api/workflows/locale';
import { agentsOf } from './selectors/sessions';
import * as aiStore from './ai-actions-store';
import * as aiSettingsStore from './ai-settings-store';
import * as goldenStore from './golden-store';
import * as backupStore from './backup-store';
import * as trashStore from './trash-store';
import * as chatStore from './chat-store';
import * as content from './engine/content';
import * as store from './engine/store';
import * as workspace from './engine/workspace';
import type { AuthActions, QueryResult, SignInResult, Simulation, DataHooks } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success } from './shared';

function useClock(): { today: string; now: string } {
  const state = useAppState();
  return { today: state.today, now: state.now };
}

function useClockTicker() {
  useEffect(() => {
    const timer = window.setInterval(() => {
      store.tick(new Date());
      content.fireDueReminders();
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
}

function useAgents(): Actor[] {
  const state = useAppState();
  return useMemo(() => agentsOf(state), [state]);
}

function usePeople(): Actor[] {
  const state = useAppState();
  return useMemo(() => Object.values(state.actors), [state]);
}

function useAccount(): QueryResult<{ name: string; email: string; timeZone: string; locale: Locale }> {
  const state = useAppState();
  const pending = useSimulatedPending('account', state.simulation.slow);
  const data = useMemo(() => ({ name: state.account.name, email: state.account.email, timeZone: state.account.timeZone, locale: activeLocale }), [state]);
  if (state.simulation.listError) return failure("The account didn't load.");
  return pending ? PENDING : success(data);
}

function useSimulation(): [Simulation, (patch: Partial<Simulation>) => void] {
  const state = useAppState();
  return [state.simulation, store.setSimulation];
}

const SIGN_IN_LATENCY_MS = 600;
const SIGN_IN_LOCK_MINUTES = 1;

function useAuth(): AuthActions {
  return useMemo(
    () => ({
      signIn: ({ email, password }) =>
        new Promise<SignInResult>((resolve) => {
          window.setTimeout(() => {
            const result = store.signIn(email, password);
            if (result === 'ok') {
              const state = store.getState();
              resolve({ kind: 'ok', userName: state.actors[state.currentActorId]?.name ?? state.account.name });
              return;
            }
            if (result === 'invalid-credentials') {
              resolve({ kind: 'invalid-credentials' });
              return;
            }
            window.setTimeout(store.unlockSignIn, SIGN_IN_LOCK_MINUTES * 60_000);
            resolve({ kind: 'too-many-attempts', retryAfterMinutes: SIGN_IN_LOCK_MINUTES });
          }, SIGN_IN_LATENCY_MS);
        }),
      signOut: () => Promise.resolve('ok' as const),
    }),
    [],
  );
}

function useServerCheck(): () => Promise<boolean> {
  return useCallback(() => Promise.resolve(true), []);
}

function useResetData() {
  return useCallback(() => {
    workspace.stopAllUploads();
    aiStore.resetAi();
    store.resetState();
    chatStore.resetChat();
    backupStore.resetBackup();
    aiSettingsStore.resetAiSettings();
    goldenStore.resetGolden();
    trashStore.resetTrash();
  }, []);
}

function useCurrentUser(): Actor {
  const state = useAppState();
  return state.actors[state.currentActorId] ?? { id: state.currentActorId, name: 'You', kind: 'human' };
}

function useRetry(): () => void {
  return useCallback(() => {
    store.setSimulation({ listError: false });
  }, []);
}

export const sessionHooks: Pick<DataHooks, 'useClock' | 'useClockTicker' | 'useAuth' | 'useServerCheck' | 'useCurrentUser' | 'useAccount' | 'usePeople' | 'useAgents' | 'useRetry' | 'useSimulation' | 'useResetData'> = {
  useClock,
  useClockTicker,
  useAuth,
  useServerCheck,
  useCurrentUser,
  useAccount,
  usePeople,
  useAgents,
  useRetry,
  useSimulation,
  useResetData,
};
