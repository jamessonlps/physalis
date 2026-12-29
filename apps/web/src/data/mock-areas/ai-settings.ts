import { useMemo, useSyncExternalStore } from 'react';

import * as aiSettingsStore from './ai-settings-store';
import type { AiSettingsActions, AiSettingsData, QueryResult, DataHooks } from '../hook-types';
import type { LocalOnlySpacesState } from '../../api/mappers/ai';
import { useAppState, success } from './shared';

function useAiSettings(): QueryResult<AiSettingsData> {
  const appState = useAppState();
  const settings = useSyncExternalStore(aiSettingsStore.subscribeAiSettings, aiSettingsStore.getAiSettingsState, aiSettingsStore.getAiSettingsState);
  const data = useMemo((): AiSettingsData => {
    const view = aiSettingsStore.simulatedAiView(settings.credentials, settings.appModels);
    return {
      providers: view.providers,
      spaces: aiSettingsStore.simulatedSpacePolicies(appState.spaces, settings.localOnly),
      mode: 'auto',
      secretsKeyMissing: false,
      appModels: view.appModels,
      brainAbilities: aiSettingsStore.simulatedBrainAbilities(settings.brainOff),
    };
  }, [appState, settings]);
  return success(data);
}

const AI_SETTINGS_ACTIONS: AiSettingsActions = {
  setLocalOnly: (spaceId, localOnly) => {
    aiSettingsStore.setSpaceLocalOnlySimulated(spaceId, localOnly);
    return Promise.resolve({ ok: true });
  },
  saveCredential: (providerId) => {
    aiSettingsStore.saveCredentialSimulated(providerId, new Date());
    return Promise.resolve({ ok: true });
  },
  removeCredential: (providerId) => {
    aiSettingsStore.removeCredentialSimulated(providerId);
    return Promise.resolve({ ok: true });
  },
  saveAppModels: (models) => {
    aiSettingsStore.saveAppModelsSimulated(models);
    return Promise.resolve({ ok: true });
  },
  setBrainAbility: (group, enabled) => {
    aiSettingsStore.setBrainAbilitySimulated(group, enabled);
    return Promise.resolve({ ok: true });
  },
};

function useAiSettingsActions(): AiSettingsActions {
  return AI_SETTINGS_ACTIONS;
}

function useLocalOnlySpaceIds(): LocalOnlySpacesState {
  const settings = useSyncExternalStore(aiSettingsStore.subscribeAiSettings, aiSettingsStore.getAiSettingsState, aiSettingsStore.getAiSettingsState);
  return useMemo(() => ({ state: 'ready', ids: [...settings.localOnly] }), [settings.localOnly]);
}

export const aiSettingsHooks: Pick<DataHooks, 'useAiSettings' | 'useAiSettingsActions' | 'useLocalOnlySpaceIds'> = { useAiSettings, useAiSettingsActions, useLocalOnlySpaceIds };
