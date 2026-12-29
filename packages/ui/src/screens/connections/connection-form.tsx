import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Button } from '#components/button';
import { Checkbox } from '#components/checkbox';
import { DialogFooter } from '#components/dialog';
import { Input } from '#components/input';
import { Label } from '#components/label';
import { RadioCard, RadioGroup } from '#components/radio-group';
import { SessionTargetsField } from '#domain/session-targets-field';
import { accessOf, CONNECTION_VALIDITY, CONNECTION_VALIDITY_DEFAULT, type ConnectionAccess } from '#lib/connection-summary';
import {
  CONNECTION_SCOPE_HELP,
  CONNECTION_SCOPE_LABEL,
  CONNECTION_SCOPES,
  type Connection,
  type ConnectionScope,
  type ConnectionValidity,
  type NewConnectionInput,
  type SessionTarget,
  type SessionTargetPath,
  type SpaceNode,
} from '#lib/domain';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';

export function placesState(places: readonly SessionTargetPath[]): { chosen: SessionTargetPath[]; wholeWorkspace: boolean } {
  const wholeWorkspace = places.some((place) => place.target.kind === 'workspace');
  return { chosen: wholeWorkspace ? [] : [...places], wholeWorkspace };
}

const ACCESS_CHOICES: readonly { value: ConnectionAccess; title: string; description: string }[] = [
  { value: 'read-only', title: m.connections.accessReadOnly, description: m.connections.accessReadOnlyHelp },
  { value: 'read-write', title: m.connections.accessReadWrite, description: m.connections.accessReadWriteHelp },
  { value: 'custom', title: m.connections.accessCustom, description: m.connections.accessCustomHelp },
];

export function ConnectionAccessField({
  access,
  onAccessChange,
  custom,
  onCustomChange,
  missingScope,
}: {
  access: ConnectionAccess;
  onAccessChange: (access: ConnectionAccess) => void;
  custom: ConnectionScope[];
  onCustomChange: (update: (current: ConnectionScope[]) => ConnectionScope[]) => void;
  missingScope: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p id="connection-permissions" className="text-sm font-semibold text-foreground">
        {m.connections.permissions}
      </p>
      <RadioGroup
        aria-labelledby="connection-permissions"
        value={access}
        onValueChange={(value) => {
          const next = ACCESS_CHOICES.find((choice) => choice.value === value);
          if (next) onAccessChange(next.value);
        }}
        className="grid-cols-1"
      >
        {ACCESS_CHOICES.map((choice) => (
          <RadioCard key={choice.value} value={choice.value} title={choice.title} description={choice.description} className="p-2.5" />
        ))}
      </RadioGroup>
      {access === 'custom' ? (
        <div role="group" aria-label={m.connections.writePermissions} className="flex flex-col border-t border-border">
          {CONNECTION_SCOPES.map((scope) => {
            const checkboxId = `connection-${scope.replace(':', '-')}`;
            return (
              <div key={scope} className="flex items-start gap-3 border-b border-border py-2">
                <Checkbox
                  id={checkboxId}
                  className="mt-0.5"
                  checked={custom.includes(scope)}
                  onCheckedChange={(checked) => {
                    onCustomChange((current) => (checked === true ? [...current, scope] : current.filter((item) => item !== scope)));
                  }}
                />
                <Label htmlFor={checkboxId} className="flex min-w-0 cursor-pointer flex-col items-start gap-0.5 font-normal">
                  <span className="text-sm font-semibold text-foreground">{CONNECTION_SCOPE_LABEL[scope]}</span>
                  <span className="text-xs text-pretty text-muted-foreground">{CONNECTION_SCOPE_HELP[scope]}</span>
                </Label>
              </div>
            );
          })}
        </div>
      ) : null}
      {missingScope ? <p className="text-xs text-destructive">{m.connections.missingScope}</p> : null}
    </div>
  );
}

export function ConnectionPlacesField({
  spaces,
  places,
  onPlacesChange,
  wholeWorkspace,
  onWholeWorkspaceChange,
  missingPlaces,
}: {
  spaces: SpaceNode[];
  places: SessionTargetPath[];
  onPlacesChange: (places: SessionTargetPath[]) => void;
  wholeWorkspace: boolean;
  onWholeWorkspaceChange: (whole: boolean) => void;
  missingPlaces: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-semibold text-foreground">{m.connections.places}</p>
      <SessionTargetsField
        label={m.connections.places}
        spaces={spaces}
        value={places}
        onChange={onPlacesChange}
        wholeWorkspace={wholeWorkspace}
        onWholeWorkspaceChange={onWholeWorkspaceChange}
        error={missingPlaces ? m.connections.missingPlaces : undefined}
      />
    </div>
  );
}

export function scopesOfAccess(access: ConnectionAccess, custom: readonly ConnectionScope[]): ConnectionScope[] {
  return access === 'read-only' ? [] : access === 'read-write' ? [...CONNECTION_SCOPES] : CONNECTION_SCOPES.filter((scope) => custom.includes(scope));
}

export function ConnectionForm({
  connection,
  spaces,
  submitting,
  error,
  onCancel,
  onSubmit,
}: {
  connection: Connection | null;
  spaces: SpaceNode[];
  submitting: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (input: NewConnectionInput) => void;
}) {
  const editing = connection !== null;
  const [name, setName] = useState(connection?.name ?? '');
  const [access, setAccess] = useState<ConnectionAccess>(connection ? accessOf(connection.scopes) : 'read-write');
  const [custom, setCustom] = useState<ConnectionScope[]>(connection && accessOf(connection.scopes) === 'custom' ? connection.scopes : ['tasks:write']);
  const initialPlaces = placesState(connection?.places ?? [{ target: { kind: 'workspace' }, path: [] }]);
  const [places, setPlaces] = useState<SessionTargetPath[]>(initialPlaces.chosen);
  const [wholeWorkspace, setWholeWorkspace] = useState(initialPlaces.wholeWorkspace);
  const [validity, setValidity] = useState<ConnectionValidity>(CONNECTION_VALIDITY_DEFAULT);
  const [touched, setTouched] = useState(false);
  const scopes = scopesOfAccess(access, custom);
  const missingName = touched && name.trim() === '';
  const missingScope = touched && access === 'custom' && scopes.length === 0;
  const missingPlaces = touched && !wholeWorkspace && places.length === 0;

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (name.trim() === '' || (access === 'custom' && scopes.length === 0) || (!wholeWorkspace && places.length === 0)) return;
        const chosen: SessionTarget[] = wholeWorkspace ? [{ kind: 'workspace' }] : places.map((place) => place.target);
        onSubmit({ name: name.trim(), scopes, places: chosen, expiresInDays: validity });
      }}
    >
      {error ? (
        <Callout tone="error" title={editing ? m.connections.notChanged : m.connections.notCreated}>
          {error}
        </Callout>
      ) : null}
      <FormField
        label={m.connections.nameLabel}
        help={m.connections.nameHelp}
        error={missingName ? m.connections.nameMissing : undefined}
      >
        <Input
          placeholder={m.connections.namePlaceholder}
          value={name}
          maxLength={60}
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

      {editing ? null : (
        <div className="flex flex-col gap-2">
          <p id="connection-expiration" className="text-sm font-semibold text-foreground">
            {m.connections.validity}
          </p>
          <RadioGroup
            aria-labelledby="connection-expiration"
            value={String(validity)}
            onValueChange={(value) => {
              const next = CONNECTION_VALIDITY.find((option) => String(option.days) === value);
              if (next) setValidity(next.days);
            }}
            className="grid-cols-2 sm:grid-cols-4"
          >
            {CONNECTION_VALIDITY.map((option) => (
              <RadioCard key={option.label} value={String(option.days)} title={option.label} className="p-2.5" />
            ))}
          </RadioGroup>
          {validity === null ? (
            <Callout tone="warning" title={m.connections.noExpiration}>
              {m.connections.noExpirationWarning}
            </Callout>
          ) : null}
        </div>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" loading={submitting}>
          {editing ? m.common.save : m.connections.create}
        </Button>
      </DialogFooter>
    </form>
  );
}
