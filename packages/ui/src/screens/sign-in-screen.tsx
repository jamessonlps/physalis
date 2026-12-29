import { m } from '@physalis/i18n';
import { useState } from 'react';

import { Button } from '#components/button';
import { Input, PasswordInput } from '#components/input';
import { AppLink } from '#components/link';
import { GoogleSignIn, type GoogleSignInOptions } from '#domain/google-sign-in';
import type { LinkDestination } from '#lib/domain';
import { AuthLayout } from '#patterns/auth-layout';
import { Callout } from '#patterns/callout';
import { FormField } from '#patterns/form-field';

export type SignInError = 'invalid-credentials' | 'too-many-attempts';

export interface SignInCredentials {
  email: string;
  password: string;
}

export interface SignInScreenProps {
  /** submitting while the server checks the password. */
  status: 'idle' | 'submitting';
  /** Server response to the last attempt. */
  error?: SignInError | null;
  /** Minutes until the next attempt is allowed, with too-many-attempts. */
  retryAfterMinutes?: number;
  /** Email already filled in, such as the one from the last sign-in. */
  defaultEmail?: string;
  onSubmit: (credentials: SignInCredentials) => void;
  /** "Continue with Google"; without this prop, the button and the separator do not appear. */
  google?: GoogleSignInOptions;
  /** Where "Create the account and workspace" leads; without this destination, the first-access invitation does not appear. */
  firstAccessTo?: LinkDestination;
  /** Why the sign-in with Google failed, already as a sentence; the password error wins if both come. */
  googleError?: string | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SignInScreen({
  status,
  error = null,
  retryAfterMinutes = 5,
  defaultEmail = '',
  onSubmit,
  google,
  firstAccessTo,
  googleError = null,
}: SignInScreenProps) {
  const [email, setEmail] = useState(defaultEmail);
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const locked = error === 'too-many-attempts';
  const submitting = status === 'submitting';

  return (
    <AuthLayout
      title={m.auth.signInTitle}
      description={m.auth.signInDescription}
      footer={
        firstAccessTo ? (
          <>
            {m.auth.firstTimeQuestion}{' '}
            <AppLink to={firstAccessTo} className="font-semibold text-primary underline-offset-4 hover:underline">
              {m.auth.firstAccessLink}
            </AppLink>
          </>
        ) : null
      }
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const next: { email?: string; password?: string } = {};
          if (!EMAIL.test(email.trim())) next.email = m.account.emailFormat;
          if (password === '') next.password = m.auth.passwordRequired;
          setFieldErrors(next);
          if (next.email !== undefined || next.password !== undefined) return;
          onSubmit({ email: email.trim(), password });
        }}
      >
        {google ? <GoogleSignIn {...google} /> : null}

        {error === 'invalid-credentials' ? (
          <Callout tone="error" title={m.auth.invalidCredentialsTitle}>
            {m.auth.invalidCredentialsDescription}
          </Callout>
        ) : null}
        {locked ? (
          <Callout tone="warning" title={m.auth.lockedTitle}>
            {m.auth.lockedDescription({ minutes: retryAfterMinutes })}
          </Callout>
        ) : null}
        {error === null && googleError !== null ? (
          <Callout tone="error" title={m.auth.googleFailedTitle}>
            {googleError}
          </Callout>
        ) : null}

        <FormField label={m.auth.emailLabel} error={fieldErrors.email}>
          <Input
            type="email"
            autoComplete="email"
            autoFocus={defaultEmail === ''}
            placeholder={m.auth.emailPlaceholder}
            value={email}
            disabled={submitting}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </FormField>
        <FormField label={m.auth.passwordLabel} error={fieldErrors.password}>
          <PasswordInput
            autoComplete="current-password"
            autoFocus={defaultEmail !== ''}
            value={password}
            disabled={submitting}
            onChange={(event) => {
              setPassword(event.target.value);
            }}
          />
        </FormField>
        <Button type="submit" size="lg" className="mt-1 w-full" loading={submitting} disabled={locked}>
          {submitting ? m.auth.signingIn : m.auth.signIn}
        </Button>
      </form>
    </AuthLayout>
  );
}
