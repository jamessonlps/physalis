import { skipToken, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AiModelSlotItem } from '@physalis/ui';
import { DEFAULT_BRAIN_ABILITIES } from '@physalis/contracts';
import { useCallback, useMemo } from 'react';

import { removeAiCredential, setAiAppModels, setAiCredential, setBrainAbility } from '../../api/endpoints/ai';
import { brainAbilityItemsOf, localOnlySpacesStateOf } from '../../api/mappers/ai';
import { aiSettingsFailureOf } from '../../api/presenters/ai';
import { fetchAiPolicies, fetchAiProviders, setSpaceLocalOnly, type AiSettingsResult } from '../../api/workflows/ai';
import { keysAffectedByAiPolicyWrite, keysAffectedByAiSettingsWrite, queryKeys } from '../../api/query-keys/index';
import type { AiSettingsActions, AiSettingsData, DataHooks, WriteResult } from '../hook-types';
import { routeWriteError } from '../query-client';
import { api } from '../source';
import { combine, failureOf, requireWorkspace, useActiveWorkspaceId, useInvalidate } from './shared';

const NO_SLOT: AiModelSlotItem = { value: null, source: null, options: [] };
const NO_APP_MODELS = { cloud: NO_SLOT, local: NO_SLOT };
const ALL_BRAIN_ABILITIES = brainAbilityItemsOf(DEFAULT_BRAIN_ABILITIES);

async function settled(write: () => Promise<unknown>): Promise<AiSettingsResult> {
  try {
    await write();
    return { ok: true };
  } catch (error) {
    return { ok: false, ...aiSettingsFailureOf(error) };
  }
}

export async function saveCredentialRouted<T>(queryClient: QueryClient, send: () => Promise<T>, invalidate: () => Promise<void>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    routeWriteError(queryClient, error);
    throw error;
  } finally {
    await invalidate();
  }
}

export async function readLocalOnlySpaceIds(queryClient: QueryClient, workspaceId: string): Promise<ReadonlySet<string>> {
  const policies = await queryClient.query({ queryKey: queryKeys.aiPolicies(workspaceId), queryFn: ({ signal }) => fetchAiPolicies(api, workspaceId, signal), staleTime: 0 });
  return new Set(policies.filter((policy) => policy.localOnly).map((policy) => policy.spaceId));
}

export const aiSettingsHooks: Pick<DataHooks, 'useAiSettings' | 'useAiSettingsActions' | 'useLocalOnlySpaceIds'> = {
  useLocalOnlySpaceIds: () => {
    const workspaceId = useActiveWorkspaceId();
    const policies = useQuery({
      queryKey: queryKeys.aiPolicies(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchAiPolicies(api, workspaceId, signal),
    });
    const { refetch } = policies;
    const retry = useCallback(() => {
      void refetch();
    }, [refetch]);
    return useMemo(() => localOnlySpacesStateOf({ status: policies.status, data: policies.data }, retry), [policies.status, policies.data, retry]);
  },
  useAiSettings: () => {
    const workspaceId = useActiveWorkspaceId();
    const providers = useQuery({
      queryKey: queryKeys.aiProviders(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchAiProviders(api, workspaceId, signal),
    });
    const policies = useQuery({
      queryKey: queryKeys.aiPolicies(workspaceId ?? ''),
      queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchAiPolicies(api, workspaceId, signal),
    });
    return combine<AiSettingsData>([providers, policies], () => ({
      providers: providers.data?.providers ?? [],
      spaces: policies.data ?? [],
      mode: providers.data?.mode ?? 'auto',
      secretsKeyMissing: providers.data?.secretsKeyMissing ?? false,
      appModels: providers.data?.appModels ?? NO_APP_MODELS,
      brainAbilities: providers.data?.brainAbilities ?? ALL_BRAIN_ABILITIES,
    }));
  },
  useAiSettingsActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByAiPolicyWrite);
    const invalidateSettings = useInvalidate(keysAffectedByAiSettingsWrite);
    const { mutateAsync: save } = useMutation({
      mutationFn: (input: { spaceId: string; localOnly: boolean }) => setSpaceLocalOnly(api, requireWorkspace(workspaceId), input.spaceId, input.localOnly),
      onSettled: invalidate,
    });
    const queryClient = useQueryClient();
    const saveSecret = useCallback(
      (providerId: string, secret: string) =>
        saveCredentialRouted(queryClient, () => setAiCredential(api, requireWorkspace(workspaceId), providerId, secret), invalidateSettings),
      [queryClient, workspaceId, invalidateSettings],
    );
    const { mutateAsync: removeSecret } = useMutation({
      mutationFn: (providerId: string) => removeAiCredential(api, requireWorkspace(workspaceId), providerId),
      onSettled: invalidateSettings,
    });
    const { mutateAsync: saveModels } = useMutation({
      mutationFn: (models: Parameters<AiSettingsActions['saveAppModels']>[0]) => setAiAppModels(api, requireWorkspace(workspaceId), models),
      onSettled: invalidateSettings,
    });
    const { mutateAsync: saveAbility } = useMutation({
      mutationFn: (input: { group: Parameters<AiSettingsActions['setBrainAbility']>[0]; enabled: boolean }) => setBrainAbility(api, requireWorkspace(workspaceId), input),
      onSettled: invalidateSettings,
    });
    return useMemo<AiSettingsActions>(
      () => ({
        setBrainAbility: (group, enabled) => settled(() => saveAbility({ group, enabled })),
        saveCredential: (providerId, secret) => settled(() => saveSecret(providerId, secret)),
        removeCredential: (providerId) => settled(() => removeSecret(providerId)),
        saveAppModels: (models) => settled(() => saveModels(models)),
        setLocalOnly: async (spaceId, localOnly): Promise<WriteResult> => {
          try {
            await save({ spaceId, localOnly });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      }),
      [save, saveSecret, removeSecret, saveModels, saveAbility],
    );
  },
};
