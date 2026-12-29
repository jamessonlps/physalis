import type { CommandPaletteRecent, CommandPaletteTask, ListOption, SpaceNode, Status } from '@physalis/ui';
import { useMemo } from 'react';

import { listOptions, hierarchy, openCount } from './selectors/lists';
import { locationOf, toSummary, listOf, pathOf } from './selectors/base';
import { canNestFolder } from './engine/folders';
import * as store from './engine/store';
import { getAiSettingsState } from './ai-settings-store';
import { moveRefusalText, moveToastText } from '../../api/presenters/structure-move';
import { syncLocale } from '../../api/workflows/locale';
import { tokensOf } from './selectors/sessions';
import type { AppMutations, ListInfo, QueryResult, DataHooks, CreateNodeResult, WriteResult, CreateConnectionResult, ConnectionEditResult } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildAppMutations(): AppMutations {
  return {
    async moveNode(request) {
      await Promise.resolve();
      const outcome = store.moveStructure(request, getAiSettingsState().localOnly);
      if (outcome.ok) {
        return { ok: true, message: moveToastText(request.kind, outcome.destination), description: request.kind === 'folder' ? outcome.destination : null, undo: outcome.undo };
      }
      if (outcome.code === 'ai_policy_change_unconfirmed') return { ok: false, reason: 'reconfirm', request: { ...request, policyChange: outcome.current } };
      return { ok: false, reason: 'refused', message: moveRefusalText(outcome.code) };
    },
    async createNode(kind, parent, name): Promise<CreateNodeResult> {
      await Promise.resolve();
      const tooDeep = kind === 'folder' && parent?.kind === 'folder' && store.getState().folders.some((item) => item.id === parent.id) && !canNestFolder(store.getState().folders, parent.id);
      const id = tooDeep ? null : store.createNode(kind, parent, name);
      if (tooDeep) return { ok: false, reason: 'failed', traceId: null };
      return id === null ? { ok: false, reason: 'not-found' } : { ok: true, id };
    },
    async renameNode(kind, id, name): Promise<WriteResult> {
      await Promise.resolve();
      store.renameNode(kind, id, name);
      return { ok: true };
    },
    async createConnection(input): Promise<CreateConnectionResult> {
      await Promise.resolve();
      const created = store.createToken(input);
      const token = tokensOf(store.getState()).find((item) => item.id === created.tokenId);
      return token ? { ok: true, token, secret: created.secret } : { ok: false, reason: 'not-found' };
    },
    updateConnection: (connectionId, edit): Promise<ConnectionEditResult> =>
      settle(() => (store.updateToken(connectionId, edit) ? { ok: true } : { ok: false, reason: 'not-found' })),
    revokeConnection: (connectionId): Promise<WriteResult> =>
      settle(() => {
        store.revokeToken(connectionId);
        return { ok: true };
      }),
    saveProfile: (profile) =>
      settle(() => {
        if (store.saveProfile(profile) !== 'ok') {
          return { ok: false as const, field: 'currentPassword' as const, message: 'The current password is wrong. Nothing was changed.' };
        }
        syncLocale(profile.locale);
        return { ok: true as const };
      }),
    changePassword: (currentPassword, nextPassword) => settle(() => store.changePassword(currentPassword, nextPassword)),
    completeOnboarding: (input) =>
      settle(() => {
        store.completeOnboarding(input);
        return { kind: 'ok' as const };
      }),
    pushRecent: store.pushRecent,
    forgetRecent: store.forgetRecent,
  };
}

function useHierarchy(): QueryResult<SpaceNode[]> {
  const state = useAppState();
  const pending = useSimulatedPending('hierarchy', state.simulation.slow);
  const data = useMemo(() => hierarchy(state), [state]);
  if (state.simulation.listError) return failure("Lists didn't load.");
  return pending ? PENDING : success(data);
}

function useList(listId: string): QueryResult<ListInfo | null> {
  const state = useAppState();
  const data = useMemo(() => {
    const list = listOf(state, listId);
    if (!list) return null;
    return {
      id: list.id,
      name: list.name,
      favorite: state.favoriteListIds.includes(list.id),
      path: pathOf(state, listId),
      statuses: list.statuses,
      openCount: openCount(state, listId),
    };
  }, [state, listId]);
  if (state.simulation.listError) return failure("The list didn't load.");
  return success(data);
}

function useListOptions(): ListOption[] {
  const state = useAppState();
  return useMemo(() => listOptions(state), [state]);
}

function usePaletteData(): { tasks: CommandPaletteTask[]; lists: ListOption[]; recent: CommandPaletteRecent[] } {
  const state = useAppState();
  return useMemo(() => {
    const lists = listOptions(state);
    const tasks = Object.values(state.tasks)
      .filter((task) => !task.archived)
      .map((task) => {
        const summary = toSummary(state, task);
        return { ref: task.ref, title: task.title, status: summary.status, location: locationOf(state, task.listId) };
      });
    const recent = state.recent.flatMap((item): CommandPaletteRecent[] => {
      if (item.kind === 'task') {
        const task = tasks.find((candidate) => candidate.ref === item.ref);
        return task ? [{ kind: 'task', ...task }] : [];
      }
      const list = lists.find((candidate) => candidate.id === item.id);
      return list ? [{ kind: 'list', ...list }] : [];
    });
    return { tasks, lists, recent };
  }, [state]);
}

function useAppMutations(): AppMutations {
  return useMemo(buildAppMutations, []);
}

function useListStatuses(listId: string): Status[] {
  const state = useAppState();
  return useMemo(() => listOf(state, listId)?.statuses ?? [], [state, listId]);
}

export const structureHooks: Pick<DataHooks, 'useHierarchy' | 'useList' | 'useListStatuses' | 'useListOptions' | 'usePaletteData' | 'useAppMutations'> = {
  useHierarchy,
  useList,
  useListStatuses,
  useListOptions,
  usePaletteData,
  useAppMutations,
};
