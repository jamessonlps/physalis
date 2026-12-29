import { GithubSettingsScreen } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { githubCredentialFailureText } from '../../../api/presenters/github';
import { screenStateOf, useGithubSettings, useGithubSettingsActions, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/github')({ component: GithubSettingsRoute });

function GithubSettingsRoute() {
  const settings = useGithubSettings();
  const actions = useGithubSettingsActions();
  const retry = useRetry();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function run(action: 'save' | 'remove', write: () => ReturnType<typeof actions.remove>) {
    setSaving(true);
    setError(null);
    void write().then((outcome) => {
      setSaving(false);
      if (outcome !== 'ok') setError(githubCredentialFailureText(outcome, action));
    });
  }

  return (
    <GithubSettingsScreen
      state={screenStateOf(settings)}
      credential={settings.data?.credential ?? null}
      secretsKeyMissing={settings.data?.secretsKeyMissing ?? false}
      saving={saving}
      error={error}
      onRetry={retry}
      onSave={(token) => {
        run('save', () => actions.save(token));
      }}
      onRemove={() => {
        run('remove', () => actions.remove());
      }}
    />
  );
}
