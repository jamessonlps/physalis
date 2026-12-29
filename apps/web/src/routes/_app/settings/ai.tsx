import { m } from '@physalis/i18n';
import { AiSettingsScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { aiSettingsFailureText, brainAbilitySettled, brainAbilityStarted, NO_BRAIN_ABILITY_ROWS, type AiSettingsTarget, type BrainAbilityRows } from '../../../api/presenters/ai';
import type { AiSettingsResult } from '../../../api/workflows/ai';
import { screenStateOf, useAiSettings, useAiSettingsActions, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/ai')({ component: AiSettingsRoute });

function failurePhrase(reason: 'not-found' | 'failed', traceId: string | null): string {
  if (reason === 'not-found') return m.aiSettings.failSpaceNotFound;
  return m.aiSettings.failSpaceSave({ traceId });
}

function AiSettingsRoute() {
  const settings = useAiSettings();
  const actions = useAiSettingsActions();
  const retry = useRetry();
  const [savingSpaceId, setSavingSpaceId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [savingProviderId, setSavingProviderId] = useState<string | null>(null);
  const [providerErrors, setProviderErrors] = useState<Readonly<Record<string, string>>>({});
  const [savingModels, setSavingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [brainRows, setBrainRows] = useState<BrainAbilityRows>(NO_BRAIN_ABILITY_ROWS);

  function settleProvider(providerId: string, target: AiSettingsTarget, result: AiSettingsResult) {
    setSavingProviderId(null);
    if (!result.ok) setProviderErrors((current) => ({ ...current, [providerId]: aiSettingsFailureText(result, target) }));
  }

  return (
    <AiSettingsScreen
      state={screenStateOf(settings)}
      providers={settings.data?.providers ?? null}
      spaces={settings.data?.spaces ?? null}
      savingSpaceId={savingSpaceId}
      spaceErrors={errors}
      {...(settings.data === undefined
        ? {}
        : { mode: settings.data.mode, secretsKeyMissing: settings.data.secretsKeyMissing, appModels: settings.data.appModels, brainAbilities: settings.data.brainAbilities })}
      savingBrainGroup={brainRows.saving}
      brainErrors={brainRows.errors}
      onSetBrainAbility={(group, enabled) => {
        setBrainRows((current) => brainAbilityStarted(current, group));
        void actions.setBrainAbility(group, enabled).then((result) => {
          setBrainRows((current) => brainAbilitySettled(current, group, result));
        });
      }}
      savingProviderId={savingProviderId}
      providerErrors={providerErrors}
      savingModels={savingModels}
      modelsError={modelsError}
      onRetry={retry}
      onSaveCredential={(providerId, secret) => {
        setSavingProviderId(providerId);
        setProviderErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== providerId)));
        void actions.saveCredential(providerId, secret).then((result) => {
          settleProvider(providerId, 'save-credential', result);
        });
      }}
      onRemoveCredential={(providerId) => {
        setSavingProviderId(providerId);
        setProviderErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== providerId)));
        void actions.removeCredential(providerId).then((result) => {
          settleProvider(providerId, 'remove-credential', result);
        });
      }}
      onSaveAppModels={(models) => {
        setSavingModels(true);
        setModelsError(null);
        void actions.saveAppModels(models).then((result) => {
          setSavingModels(false);
          if (!result.ok) setModelsError(aiSettingsFailureText(result, 'models'));
        });
      }}
      onSetLocalOnly={(spaceId, localOnly) => {
        setSavingSpaceId(spaceId);
        setErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== spaceId)));
        void actions.setLocalOnly(spaceId, localOnly).then((result) => {
          setSavingSpaceId(null);
          if (!result.ok) setErrors((current) => ({ ...current, [spaceId]: failurePhrase(result.reason, result.reason === 'failed' ? result.traceId : null) }));
        });
      }}
    />
  );
}
