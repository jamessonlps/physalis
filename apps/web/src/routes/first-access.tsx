import { m } from '@physalis/i18n';
import { OnboardingScreen, toast, type OnboardingField } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { tooManyFirstAccessText } from '../api/presenters/account';
import { useAppMutations } from '../data/hooks';
import { requireFirstAccessOpen } from '../data/session';
import { DATA_MODE } from '../data/source';

export const Route = createFileRoute('/first-access')({
  beforeLoad: ({ context, location }) => requireFirstAccessOpen(context.queryClient, location.pathname),
  component: OnboardingRoute,
});

function OnboardingRoute() {
  const mutations = useAppMutations();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'idle' | 'submitting'>('idle');
  const [errors, setErrors] = useState<Partial<Record<OnboardingField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);

  return (
    <OnboardingScreen
      status={status}
      errors={errors}
      formError={formError}
      {...(DATA_MODE === 'mock' ? { google: {} } : {})}
      onSubmit={(input) => {
        setStatus('submitting');
        setErrors({});
        setFormError(null);
        void mutations.completeOnboarding(input).then((result) => {
          setStatus('idle');
          switch (result.kind) {
            case 'ok':
              toast.success(m.auth.accountCreatedTitle, { description: m.auth.accountCreatedDescription({ workspace: input.workspace }) });
              void navigate({ to: '/' });
              return;
            case 'field':
              setErrors({ [result.field]: result.message });
              return;
            case 'form':
              setFormError(result.message);
              return;
            case 'already-done':
              toast(m.auth.firstAccessDone, { description: m.auth.firstAccessDoneDescription });
              void navigate({ to: '/sign-in' });
              return;
            case 'too-many-attempts':
              setFormError(tooManyFirstAccessText(result.retryAfterMinutes));
              return;
            case 'unavailable':
              setFormError(m.auth.firstAccessNoResponse);
              return;
          }
        });
      }}
    />
  );
}
