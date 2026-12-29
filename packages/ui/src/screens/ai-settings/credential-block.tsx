import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { KeyRoundIcon } from 'lucide-react';
import { useState, type SyntheticEvent } from 'react';

import { ConfirmDialog } from '#components/confirm-dialog';
import { Button } from '#components/button';
import { Input } from '#components/input';
import {
  aiCredentialRemovable,
  aiCredentialRemoveText,
  aiCredentialSetLabel,
  aiCredentialStatus,
  type AiCredentialItem,
  type AiProviderItem,
} from '#lib/ai-settings';
import { FormField } from '#patterns/form-field';

export function CredentialBlock({
  provider,
  credential,
  saving,
  error,
  secretsKeyMissing,
  onSave,
  onRemove,
}: {
  provider: AiProviderItem;
  credential: AiCredentialItem;
  saving: boolean;
  error: string | undefined;
  secretsKeyMissing: boolean;
  onSave: ((secret: string) => void) | undefined;
  onRemove: (() => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [secret, setSecret] = useState('');
  const [removing, setRemoving] = useState(false);
  const status = aiCredentialStatus(credential);
  const isKey = credential.kind === 'key';
  const removeLabel = credential.kind === 'key' ? m.aiSettings.removeKey : m.aiSettings.removeAddress;
  const canRemove = onRemove !== undefined && aiCredentialRemovable(credential);
  const fieldId = `ai-credential-${provider.id}`;

  function close() {
    setEditing(false);
    setSecret('');
  }

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const value = secret.trim();
    if (value === '' || onSave === undefined) return;
    onSave(value);
    close();
  }

  return (
    <div data-slot="ai-credential" data-state={credential.state} className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex items-start gap-1.5 text-sm">
        <KeyRoundIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className={cn('font-semibold', credential.state === 'unreadable' ? 'text-destructive' : 'text-foreground')}>{status.text}</p>
          {status.hint === null ? null : <p className="text-xs text-muted-foreground">{status.hint}</p>}
        </div>
      </div>

      {editing ? (
        <form noValidate className="flex flex-col gap-2" onSubmit={submit}>
          <FormField
            label={isKey ? m.aiSettings.keyFieldLabel({ name: provider.name }) : m.aiSettings.addressFieldLabel}
            help={isKey ? m.aiSettings.keyFieldHelp : m.aiSettings.addressFieldHelp}
          >
            {isKey ? (
              <Input
                type="password"
                name={fieldId}
                autoComplete="off"
                spellCheck={false}
                value={secret}
                onChange={(event) => {
                  setSecret(event.target.value);
                }}
              />
            ) : (
              <Input
                type="url"
                name={fieldId}
                autoComplete="off"
                spellCheck={false}
                placeholder={m.aiSettings.placeholderOllama}
                value={secret}
                onChange={(event) => {
                  setSecret(event.target.value);
                }}
              />
            )}
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={saving} disabled={secret.trim() === ''}>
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
              variant="outline"
              size="sm"
              loading={saving}
              disabled={secretsKeyMissing}
              onClick={() => {
                setEditing(true);
              }}
            >
              {aiCredentialSetLabel(credential)}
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
              {removeLabel}
            </Button>
          ) : null}
        </div>
      )}

      {error === undefined ? null : (
        <p role="alert" className="text-xs font-semibold text-destructive">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={isKey ? m.aiSettings.removeKeyTitle({ name: provider.name }) : m.aiSettings.removeAddressTitle({ name: provider.name })}
        description={aiCredentialRemoveText(credential, provider.name)}
        confirmLabel={removeLabel}
        cancelLabel={isKey ? m.aiSettings.keepKey : m.aiSettings.keepAddress}
        onConfirm={() => {
          setRemoving(false);
          onRemove?.();
        }}
      />
    </div>
  );
}
