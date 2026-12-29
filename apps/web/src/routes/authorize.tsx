import { AppStateScreen, AuthorizeAppScreen, type AuthorizeAppError } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { authorizeSearchOf, toAuthorizeAppError } from '../api/mappers/oauth';
import type { OauthDecisionResult } from '../api/workflows/oauth-authorize';
import { useHierarchy, useOauthDecision, useOauthRequest } from '../data/hooks';
import { requireSession } from '../data/session';

interface AuthorizeSearch {
  request?: string;
  error?: string;
}

export const Route = createFileRoute('/authorize')({
  validateSearch: (search: Record<string, unknown>): AuthorizeSearch => authorizeSearchOf(search),
  beforeLoad: ({ context, location }) => requireSession(context.queryClient, location),
  pendingComponent: () => <AppStateScreen kind="initial-loading" />,
  component: AuthorizeRoute,
});

type Outcome = { kind: 'form' } | { kind: 'done'; decision: 'approved' | 'denied' } | { kind: 'expired' };

function AuthorizeRoute() {
  const { request: requestId, error } = Route.useSearch();
  const request = useOauthRequest(error === undefined ? requestId : undefined);
  const hierarchy = useHierarchy();
  const decision = useOauthDecision(requestId);
  const [submitting, setSubmitting] = useState<'approve' | 'deny' | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'form' });

  const follow = (result: OauthDecisionResult) => {
    if (result.kind === 'redirect') {
      window.location.assign(result.url);
      return;
    }
    setSubmitting(null);
    if (result.kind === 'failed') setSubmitError(result.message);
    else setOutcome(result);
  };

  const screenError: AuthorizeAppError | null =
    error !== undefined ? toAuthorizeAppError(error) : requestId === undefined || outcome.kind === 'expired' || (request.status === 'success' && request.data === null) ? 'request-expired' : null;

  if (outcome.kind === 'done') return <AuthorizeAppScreen state="done" decision={outcome.decision} spaces={[]} onApprove={() => undefined} onDeny={() => undefined} />;
  if (screenError !== null) return <AuthorizeAppScreen state="error" error={screenError} spaces={[]} onApprove={() => undefined} onDeny={() => undefined} />;
  if (request.status === 'error') return <AuthorizeAppScreen state="error" error="invalid-request" spaces={[]} onApprove={() => undefined} onDeny={() => undefined} />;

  return (
    <AuthorizeAppScreen
      state={request.status === 'success' && hierarchy.status !== 'pending' ? 'ready' : 'loading'}
      request={request.data ?? null}
      spaces={hierarchy.data ?? []}
      submitting={submitting}
      submitError={submitError}
      onApprove={(input) => {
        setSubmitting('approve');
        setSubmitError(null);
        void decision.approve(input).then(follow);
      }}
      onDeny={() => {
        setSubmitting('deny');
        setSubmitError(null);
        void decision.deny().then(follow);
      }}
    />
  );
}
