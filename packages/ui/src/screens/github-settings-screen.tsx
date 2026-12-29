import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ExternalLinkIcon, KeyRoundIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button } from '#components/button';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Input } from '#components/input';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import type { GithubCredentialView, ScreenState } from '#lib/domain';
import {
  GITHUB_NEW_TOKEN_URL,
  githubCredentialRemovable,
  githubCredentialSetLabel,
  githubCredentialStatus,
  githubCredentialTone,
} from '#lib/pull-requests';
import { focusRing } from '#lib/styles';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';
import { HelpCode, HelpItem, HelpList, HelpStep, HelpSteps } from '#patterns/help-sheet';
import { SettingsLayout } from '#patterns/settings-layout';

export interface GithubSettingsScreenProps {
  state: ScreenState;
  /** Required when state is ready. */
  credential?: GithubCredentialView | null;
  /** The server is without the secrets key: a token cannot be saved (removing one still works). */
  secretsKeyMissing?: boolean;
  /** A save or a removal is on its way. */
  saving?: boolean;
  /** Why the last save or removal did not happen. */
  error?: string | null;
  /** Saves the personal token; the field closes and its text is dropped right away. */
  onSave?: (token: string) => void;
  onRemove?: () => void;
  onRetry?: () => void;
}

const TONE_CLASS = { ok: 'text-success', muted: 'text-foreground', error: 'text-destructive' } as const;

const HELP_MARKS = {
  em: (children: ReactNode) => <em>{children}</em>,
  code: (children: ReactNode) => <HelpCode>{children}</HelpCode>,
};

function CredentialCard({
  credential,
  secretsKeyMissing,
  saving,
  error,
  onSave,
  onRemove,
}: {
  credential: GithubCredentialView;
  secretsKeyMissing: boolean;
  saving: boolean;
  error: string | null;
  onSave: ((token: string) => void) | undefined;
  onRemove: (() => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [token, setToken] = useState('');
  const [removing, setRemoving] = useState(false);
  const status = githubCredentialStatus(credential, secretsKeyMissing);
  const opener = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const canRemove = onRemove !== undefined && githubCredentialRemovable(credential);

  useEffect(() => {
    const button = opener.current;
    if (!returnFocus.current || editing || button === null || button.disabled) return;
    returnFocus.current = false;
    button.focus();
  }, [editing, saving]);

  function close() {
    returnFocus.current = true;
    setEditing(false);
    setToken('');
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const value = token.trim();
    if (value === '' || onSave === undefined) return;
    onSave(value);
    close();
  }

  return (
    <section aria-labelledby="github-token" data-slot="github-credential" data-state={credential.state} className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 id="github-token" className="text-base font-bold text-foreground">
        {m.github.tokenCardTitle}
      </h2>
      <div className="flex items-start gap-1.5 text-sm">
        <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5" aria-live="polite">
          <p className={cn('font-semibold', TONE_CLASS[githubCredentialTone(credential)])}>{status.text}</p>
          {status.hint === null ? null : <p className="text-xs text-muted-foreground">{status.hint}</p>}
        </div>
      </div>

      {editing ? (
        <form noValidate className="flex flex-col gap-2" onSubmit={submit}>
          <FormField label={m.github.tokenFieldLabel} help={m.github.tokenFieldHelp}>
            <Input
              type="password"
              name="github-token"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={token}
              onChange={(event) => {
                setToken(event.target.value);
              }}
            />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={saving} disabled={token.trim() === ''}>
              {m.common.save}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={close}>
              {m.common.cancel}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          {onSave === undefined ? null : (
            <Button
              ref={opener}
              variant="outline"
              size="sm"
              loading={saving}
              disabled={secretsKeyMissing}
              onClick={() => {
                setEditing(true);
              }}
            >
              {githubCredentialSetLabel(credential)}
            </Button>
          )}
          {canRemove ? (
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                setRemoving(true);
              }}
            >
              {m.github.removeToken}
            </Button>
          ) : null}
        </div>
      )}

      {error === null ? null : (
        <p role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={m.github.removeTokenTitle}
        description={m.github.removeTokenDescription}
        confirmLabel={m.github.removeToken}
        cancelLabel={m.github.keepToken}
        onConfirm={() => {
          setRemoving(false);
          onRemove?.();
        }}
      />
    </section>
  );
}

function HowTo() {
  return (
    <section aria-labelledby="github-how-to" className="flex flex-col gap-3">
      <h2 id="github-how-to" className="text-base font-bold text-foreground">
        {m.github.howToTitle}
      </h2>
      <HelpSteps>
        <HelpStep>
          <span>
            <RichMessage
              text={m.github.howToStep1}
              marks={{
                ...HELP_MARKS,
                link: (children) => (
                  <a
                    href={GITHUB_NEW_TOKEN_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn('inline-flex items-center gap-1 rounded-xs font-semibold text-primary underline underline-offset-4 hover:text-primary/80', focusRing)}
                  >
                    {children}
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </a>
                ),
              }}
            />
          </span>
        </HelpStep>
        <HelpStep>
          <span>
            <RichMessage text={m.github.howToStep2} marks={HELP_MARKS} />
          </span>
        </HelpStep>
        <HelpStep>
          <span>
            <RichMessage text={m.github.howToStep3} marks={HELP_MARKS} />
          </span>
        </HelpStep>
        <HelpStep>
          <span>{m.github.howToStep4}</span>
        </HelpStep>
      </HelpSteps>
      <HelpList>
        <HelpItem>
          <RichMessage text={m.github.howToNoteFineGrained} marks={HELP_MARKS} />
        </HelpItem>
        <HelpItem>{m.github.howToNoteServer}</HelpItem>
      </HelpList>
    </section>
  );
}

export function GithubSettingsScreen({
  state,
  credential = null,
  secretsKeyMissing = false,
  saving = false,
  error = null,
  onSave,
  onRemove,
  onRetry,
}: GithubSettingsScreenProps) {
  const failed = state === 'error' || (state === 'ready' && credential === null);
  return (
    <SettingsLayout section="github" busy={state === 'loading'} description={m.github.settingsDescription}>
      {state === 'loading' ? (
        <div aria-busy className="flex flex-col gap-4">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-24 w-full" />
          <span className="sr-only">{m.github.loadingSettings}</span>
        </div>
      ) : null}

      {failed ? (
        <EmptyState
          kind="error"
          title={m.github.settingsLoadFailedTitle}
          description={m.github.settingsLoadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && credential !== null ? (
        <div className="flex flex-col gap-6">
          {secretsKeyMissing ? (
            <Callout tone="warning" title={m.github.secretsMissingTitle}>
              <RichMessage text={m.github.secretsMissingDescription} marks={HELP_MARKS} />
            </Callout>
          ) : null}
          <CredentialCard credential={credential} secretsKeyMissing={secretsKeyMissing} saving={saving} error={error} onSave={onSave} onRemove={onRemove} />
          <HowTo />
        </div>
      ) : null}
    </SettingsLayout>
  );
}
