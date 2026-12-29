import { m } from '@physalis/i18n';
import { AppWindowIcon, LaptopIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Input } from '#components/input';
import { Skeleton } from '#components/skeleton';
import {
  AUTHORIZE_DESCRIPTION,
  AUTHORIZE_ERROR_TEXT,
  authorizeAccessDefault,
  authorizeDefaultName,
  authorizeDestination,
  authorizeDoneText,
  authorizeTitle,
  LOCAL_APP_NOTE,
  REMOTE_APP_NOTE,
} from '#lib/authorize-app';
import type { ConnectionAccess } from '#lib/connection-summary';
import type { AuthorizeAppError, AuthorizeAppInput, AuthorizeAppRequest, ConnectionScope, SessionTarget, SessionTargetPath, SpaceNode } from '#lib/domain';
import { AuthLayout } from '#patterns/auth-layout';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';

import { ConnectionAccessField, ConnectionPlacesField, scopesOfAccess } from './connections/connection-form';

export interface AuthorizeAppScreenProps {
  /** `loading` while the request is read, `error` without a request to show, `done` once decided and the browser stays here. */
  state: 'loading' | 'ready' | 'error' | 'done';
  /** The request waiting for the person, with `ready`. */
  request?: AuthorizeAppRequest | null;
  /** Why there is no request, with `error`. */
  error?: AuthorizeAppError | null;
  /** What the person decided, with `done`. */
  decision?: 'approved' | 'denied' | null;
  /** The tree of the workspace, to choose the places of the new connection. */
  spaces: SpaceNode[];
  /** Which button is waiting for the server. */
  submitting?: 'approve' | 'deny' | null;
  /** The decision did not go through, already as a sentence. */
  submitError?: string | null;
  onApprove: (input: AuthorizeAppInput) => void;
  onDeny: () => void;
}

function AuthorizeForm({
  request,
  spaces,
  submitting,
  submitError,
  onApprove,
  onDeny,
}: {
  request: AuthorizeAppRequest;
  spaces: SpaceNode[];
  submitting: 'approve' | 'deny' | null;
  submitError: string | null;
  onApprove: (input: AuthorizeAppInput) => void;
  onDeny: () => void;
}) {
  const start = authorizeAccessDefault(request.requestedScopes);
  const [name, setName] = useState(authorizeDefaultName(request.client));
  const [access, setAccess] = useState<ConnectionAccess>(start.access);
  const [custom, setCustom] = useState<ConnectionScope[]>(start.custom);
  const [places, setPlaces] = useState<SessionTargetPath[]>([]);
  const [wholeWorkspace, setWholeWorkspace] = useState(true);
  const [touched, setTouched] = useState(false);
  const scopes = scopesOfAccess(access, custom);
  const missingName = touched && name.trim() === '';
  const missingScope = touched && access === 'custom' && scopes.length === 0;
  const missingPlaces = touched && !wholeWorkspace && places.length === 0;
  const busy = submitting !== null;
  const ClientIcon = request.client.local ? LaptopIcon : AppWindowIcon;

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (name.trim() === '' || (access === 'custom' && scopes.length === 0) || (!wholeWorkspace && places.length === 0)) return;
        const chosen: SessionTarget[] = wholeWorkspace ? [{ kind: 'workspace' }] : places.map((place) => place.target);
        onApprove({ name: name.trim(), scopes, places: chosen });
      }}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary text-secondary-foreground">
          <ClientIcon className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-sm font-bold text-foreground">{request.client.name}</p>
          <p className="text-xs text-pretty text-muted-foreground">{authorizeDestination(request.client)}</p>
        </div>
      </div>
      <Callout tone={request.client.local ? 'info' : 'warning'}>{request.client.local ? LOCAL_APP_NOTE : REMOTE_APP_NOTE}</Callout>
      {submitError ? (
        <Callout tone="error" title={m.auth.authorizeFailedTitle}>
          {submitError}
        </Callout>
      ) : null}

      <FormField
        label={m.auth.connectionNameLabel}
        help={m.auth.connectionNameHelp}
        error={missingName ? m.auth.connectionNameRequired : undefined}
      >
        <Input
          value={name}
          maxLength={60}
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </FormField>

      <ConnectionAccessField access={access} onAccessChange={setAccess} custom={custom} onCustomChange={setCustom} missingScope={missingScope} />

      <ConnectionPlacesField
        spaces={spaces}
        places={places}
        onPlacesChange={setPlaces}
        wholeWorkspace={wholeWorkspace}
        onWholeWorkspaceChange={setWholeWorkspace}
        missingPlaces={missingPlaces}
      />

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" loading={submitting === 'deny'} disabled={busy} onClick={onDeny}>
          {m.auth.decline}
        </Button>
        <Button type="submit" loading={submitting === 'approve'} disabled={busy}>
          {m.auth.authorize}
        </Button>
      </div>
    </form>
  );
}

export function AuthorizeAppScreen({
  state,
  request = null,
  error = null,
  decision = null,
  spaces,
  submitting = null,
  submitError = null,
  onApprove,
  onDeny,
}: AuthorizeAppScreenProps) {
  if (state === 'ready' && request !== null) {
    return (
      <AuthLayout title={authorizeTitle(request.client)} description={AUTHORIZE_DESCRIPTION} width="md">
        <AuthorizeForm request={request} spaces={spaces} submitting={submitting} submitError={submitError} onApprove={onApprove} onDeny={onDeny} />
      </AuthLayout>
    );
  }
  if (state === 'done' && decision !== null) {
    const done = authorizeDoneText(decision);
    return (
      <AuthLayout title={done.title} width="md">
        <Callout tone={decision === 'approved' ? 'success' : 'info'}>{done.description}</Callout>
      </AuthLayout>
    );
  }
  if (state === 'error' || state === 'done') {
    const text = AUTHORIZE_ERROR_TEXT[error ?? 'request-expired'];
    return (
      <AuthLayout title={m.auth.authorizeScreenTitle} width="md">
        <Callout tone="error" title={text.title}>
          {text.description}
        </Callout>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title={m.auth.authorizeScreenTitle} description={m.auth.loadingRequest} width="md">
      <div className="flex flex-col gap-4" aria-busy>
        <div className="flex items-center gap-3">
          <Skeleton className="size-9" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3.5 w-56" />
          </div>
        </div>
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-9 w-full" />
        <span className="sr-only">{m.auth.loadingRequestSr}</span>
      </div>
    </AuthLayout>
  );
}
