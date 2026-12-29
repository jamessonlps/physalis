import type { GoogleSignInError } from '@physalis/contracts';
import { m } from '@physalis/i18n';
import { SignInScreen, toast, type SignInError } from '@physalis/ui';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { GOOGLE_START_PATH } from '../api/endpoints/google';
import { googleErrorOf } from '../api/mappers/google';
import { googleErrorPhrase } from '../api/presenters/google';
import { safeReturnPath } from '../api/core/routing';
import { useAuth, useFirstAccessOpen, useGoogleSignInEnabled } from '../data/hooks';
import { DATA_MODE } from '../data/source';

interface SignInSearch {
  from?: string;
  google?: GoogleSignInError;
}

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch => {
    const back = safeReturnPath(search['from']);
    const google = googleErrorOf(search['google']);
    return { ...(back === null ? {} : { from: back }), ...(google === null ? {} : { google }) };
  },
  component: SignInRoute,
});

function startGoogle(): void {
  window.location.assign(GOOGLE_START_PATH);
}

function SignInRoute() {
  const auth = useAuth();
  const firstAccessOpen = useFirstAccessOpen();
  const googleEnabled = useGoogleSignInEnabled();
  const navigate = useNavigate();
  const { from, google: googleCode } = Route.useSearch();
  const [status, setStatus] = useState<'idle' | 'submitting'>('idle');
  const [error, setError] = useState<SignInError | null>(null);
  const [retryAfterMinutes, setRetryAfterMinutes] = useState<number | null>(null);
  const [googleError, setGoogleError] = useState<GoogleSignInError | null>(googleCode ?? null);

  useEffect(() => {
    if (googleCode === undefined) return;
    if (googleCode === 'first_access_open') {
      void navigate({ to: '/first-access', replace: true });
      return;
    }
    void navigate({ to: '/sign-in', search: from === undefined ? {} : { from }, replace: true });
  }, [googleCode, from, navigate]);

  useEffect(() => {
    if (retryAfterMinutes === null) return undefined;
    const timer = window.setTimeout(() => {
      setError(null);
      setRetryAfterMinutes(null);
    }, retryAfterMinutes * 60_000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [retryAfterMinutes]);

  return (
    <SignInScreen
      status={status}
      error={error}
      {...(retryAfterMinutes === null ? {} : { retryAfterMinutes })}
      {...(DATA_MODE === 'mock' ? { google: {} } : {})}
      {...(DATA_MODE === 'api' && googleEnabled && !firstAccessOpen ? { google: { onContinue: startGoogle } } : {})}
      googleError={googleError === null ? null : googleErrorPhrase(googleError)}
      {...(firstAccessOpen ? { firstAccessTo: { kind: 'onboarding' } } : {})}
      onSubmit={({ email, password }) => {
        setGoogleError(null);
        setStatus('submitting');
        void auth.signIn({ email, password }).then((result) => {
          setStatus('idle');
          switch (result.kind) {
            case 'ok':
              setError(null);
              toast(m.auth.signedInAs({ name: result.userName }));
              void navigate({ to: from ?? '/' });
              return;
            case 'invalid-credentials':
              setError('invalid-credentials');
              return;
            case 'too-many-attempts':
              setError('too-many-attempts');
              setRetryAfterMinutes(result.retryAfterMinutes);
              return;
            case 'unavailable':
              void navigate({ to: '/state/server-unavailable', search: from === undefined ? {} : { from } });
              return;
          }
        });
      }}
    />
  );
}
