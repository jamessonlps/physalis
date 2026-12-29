import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Button } from '#components/button';
import { Input, PasswordInput } from '#components/input';
import { AppLink } from '#components/link';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { GoogleSignIn, type GoogleSignInOptions } from '#domain/google-sign-in';
import { TIME_ZONES } from '#lib/time-zones';
import { AuthLayout } from '#patterns/auth-layout';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';

export type OnboardingField = 'name' | 'email' | 'password' | 'workspace';

export interface OnboardingInput {
  name: string;
  email: string;
  password: string;
  workspace: string;
  timeZone: string;
}

export interface OnboardingScreenProps {
  status: 'idle' | 'submitting';
  /** Server errors per field, such as an email already in use. */
  errors?: Partial<Record<OnboardingField, string>>;
  /** Error that does not belong to a single field. */
  formError?: string | null;
  onSubmit: (input: OnboardingInput) => void;
  /** "Continue with Google"; without this prop, the button and the separator do not appear. */
  google?: GoogleSignInOptions;
  /** Initial values, such as those that came back from the server together with an error. */
  defaultValues?: Partial<Omit<OnboardingInput, 'password'>>;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 12;

function validate(input: OnboardingInput): Partial<Record<OnboardingField, string>> {
  const errors: Partial<Record<OnboardingField, string>> = {};
  if (input.name.trim() === '') errors.name = m.account.nameRequired;
  if (!EMAIL.test(input.email.trim())) errors.email = m.account.emailFormat;
  if (input.password.length < MIN_PASSWORD) errors.password = m.auth.passwordMinimumDescription({ min: MIN_PASSWORD });
  if (input.workspace.trim() === '') errors.workspace = m.auth.workspaceRequired;
  return errors;
}

export function OnboardingScreen({
  status,
  errors = {},
  formError = null,
  onSubmit,
  google,
  defaultValues = {},
}: OnboardingScreenProps) {
  const [input, setInput] = useState<OnboardingInput>({
    name: '',
    email: '',
    workspace: '',
    timeZone: 'America/Sao_Paulo',
    ...defaultValues,
    password: '',
  });
  const [clientErrors, setClientErrors] = useState<Partial<Record<OnboardingField, string>>>({});
  const shown = { ...errors, ...clientErrors };
  const submitting = status === 'submitting';

  function set<K extends keyof OnboardingInput>(key: K, value: OnboardingInput[K]) {
    setInput((current) => ({ ...current, [key]: value }));
  }

  return (
    <AuthLayout
      width="md"
      title={m.auth.firstAccessTitle}
      description={m.auth.firstAccessDescription}
      footer={
        <>
          {m.auth.alreadyHaveAccount}{' '}
          <AppLink to={{ kind: 'sign-in' }} className="font-semibold text-primary underline-offset-4 hover:underline">
            {m.auth.signIn}
          </AppLink>
        </>
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const next = validate(input);
          setClientErrors(next);
          if (Object.keys(next).length > 0) return;
          onSubmit({ ...input, name: input.name.trim(), email: input.email.trim(), workspace: input.workspace.trim() });
        }}
      >
        {google ? <GoogleSignIn {...google} /> : null}
        {formError ? (
          <Callout tone="error" title={m.auth.accountNotCreated}>
            {formError}
          </Callout>
        ) : null}

        <fieldset className="flex flex-col gap-4" disabled={submitting}>
          <legend className="sr-only">{m.auth.accountLegend}</legend>
          <FormField label={m.auth.yourName} error={shown.name}>
            <Input
              autoComplete="name"
              autoFocus
              placeholder={m.auth.yourNamePlaceholder}
              value={input.name}
              onChange={(event) => {
                set('name', event.target.value);
              }}
            />
          </FormField>
          <FormField label={m.auth.emailLabel} error={shown.email}>
            <Input
              type="email"
              autoComplete="email"
              placeholder={m.auth.emailPlaceholder}
              value={input.email}
              onChange={(event) => {
                set('email', event.target.value);
              }}
            />
          </FormField>
          <FormField label={m.auth.passwordLabel} help={m.auth.passwordMinimumHint({ min: MIN_PASSWORD })} error={shown.password}>
            <PasswordInput
              autoComplete="new-password"
              value={input.password}
              onChange={(event) => {
                set('password', event.target.value);
              }}
            />
          </FormField>
        </fieldset>

        <fieldset className="flex flex-col gap-4 border-t border-border pt-4" disabled={submitting}>
          <legend className="sr-only">{m.auth.workspaceLegend}</legend>
          <FormField
            label={m.auth.workspaceNameLabel}
            help={m.auth.workspaceNameHelp}
            error={shown.workspace}
          >
            <Input
              placeholder={m.auth.workspaceNamePlaceholder}
              value={input.workspace}
              onChange={(event) => {
                set('workspace', event.target.value);
              }}
            />
          </FormField>
          <FormField label={m.account.timeZoneLabel} help={m.account.timeZoneHelp}>
            <Select
              value={input.timeZone}
              onValueChange={(value) => {
                set('timeZone', value);
              }}
            >
              <SelectTrigger className="w-full" aria-label={m.account.timeZoneLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TIME_ZONES.map((zone) => (
                  <SelectItem key={zone.value} value={zone.value}>
                    {zone.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
        </fieldset>

        <Button type="submit" size="lg" className="mt-1 w-full" loading={submitting}>
          {submitting ? m.auth.creating : m.auth.createAccountAndWorkspace}
        </Button>
      </form>
    </AuthLayout>
  );
}
