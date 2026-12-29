import { m } from '@physalis/i18n';
import { useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Input, PasswordInput } from '#components/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { Skeleton } from '#components/skeleton';
import { EmptyState } from '#domain/empty-state';
import type { ScreenState } from '#lib/domain';
import { timeZoneOptions } from '#lib/time-zones';
import { FormField } from '#patterns/form-field';
import { SettingsLayout } from '#patterns/settings-layout';

import { LanguageField, type Locale } from './account/language-field';

export interface AccountProfile {
  name: string;
  email: string;
  timeZone: string;
  locale: Locale;
}

export interface ProfileChange extends AccountProfile {
  currentPassword?: string;
}

export interface ProfileError {
  field: 'email' | 'currentPassword';
  message: string;
}

export interface PasswordChange {
  current: string;
  next: string;
}

export interface PasswordChangeError {
  field: 'current' | 'next';
  message: string;
}

export interface AccountSettingsScreenProps {
  state: ScreenState;
  /** null outside ready. */
  account: AccountProfile | null;
  profileStatus?: 'idle' | 'saving';
  passwordStatus?: 'idle' | 'saving';
  /** Error when saving the profile, such as an email already in use or the current password refused. */
  profileError?: ProfileError | null;
  passwordError?: PasswordChangeError | null;
  /** Changes on every successful password change: the password fields go back to empty. */
  passwordChangedAt?: string | null;
  onSaveProfile: (profile: ProfileChange) => void;
  onChangePassword: (change: PasswordChange) => void;
  onRetry?: () => void;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 12;

function FormSection({ id, title, description, children }: { id: string; title: string; description: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid gap-4 border-t border-border pt-6 first:border-t-0 first:pt-0 md:grid-cols-5 md:gap-8">
      <div className="flex flex-col gap-1 md:col-span-2">
        <h2 id={id} className="text-lg font-bold text-foreground">
          {title}
        </h2>
        <p className="text-sm text-pretty text-muted-foreground">{description}</p>
      </div>
      <div className="md:col-span-3">{children}</div>
    </section>
  );
}

function ProfileForm({
  account,
  saving,
  error,
  onSave,
}: {
  account: AccountProfile;
  saving: boolean;
  error: ProfileError | null;
  onSave: (profile: ProfileChange) => void;
}) {
  const [name, setName] = useState(account.name);
  const [email, setEmail] = useState(account.email);
  const [timeZone, setTimeZone] = useState(account.timeZone);
  const [language, setLanguage] = useState(account.locale);
  const [currentPassword, setCurrentPassword] = useState('');
  const [errors, setErrors] = useState<{ name?: string; email?: string; currentPassword?: string }>({});
  const emailChanged = email.trim() !== account.email;
  const changed = name.trim() !== account.name || emailChanged || timeZone !== account.timeZone || language !== account.locale;
  const asksPassword = emailChanged || error?.field === 'currentPassword';

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const next: { name?: string; email?: string; currentPassword?: string } = {};
        if (name.trim() === '') next.name = m.account.nameRequired;
        if (!EMAIL.test(email.trim())) next.email = m.account.emailFormat;
        if (emailChanged && currentPassword === '') next.currentPassword = m.account.passwordNeededForEmail;
        setErrors(next);
        if (Object.keys(next).length > 0) return;
        onSave({ name: name.trim(), email: email.trim(), timeZone, locale: language, ...(emailChanged ? { currentPassword } : {}) });
      }}
    >
      <FormField label={m.account.nameLabel} help={m.account.nameHelp} error={errors.name}>
        <Input
          autoComplete="name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </FormField>
      <FormField label={m.account.emailLabel} help={m.account.emailHelp} error={errors.email ?? (error?.field === 'email' ? error.message : undefined)}>
        <Input
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
      </FormField>
      {asksPassword ? (
        <FormField
          label={m.account.currentPasswordLabel}
          help={m.account.currentPasswordHelp}
          error={errors.currentPassword ?? (error?.field === 'currentPassword' ? error.message : undefined)}
        >
          <PasswordInput
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => {
              setCurrentPassword(event.target.value);
            }}
          />
        </FormField>
      ) : null}
      <FormField label={m.account.timeZoneLabel} help={m.account.timeZoneHelp}>
        <Select
          value={timeZone}
          onValueChange={(value) => {
            setTimeZone(value);
          }}
        >
          <SelectTrigger className="w-full" aria-label={m.account.timeZoneLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {timeZoneOptions(account.timeZone).map((zone) => (
              <SelectItem key={zone.value} value={zone.value}>
                {zone.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormField>
      <LanguageField value={language} onChange={setLanguage} />
      <div className="flex justify-end gap-2">
        {changed ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setName(account.name);
              setEmail(account.email);
              setTimeZone(account.timeZone);
              setLanguage(account.locale);
              setCurrentPassword('');
              setErrors({});
            }}
          >
            {m.common.undo}
          </Button>
        ) : null}
        <Button type="submit" disabled={!changed} loading={saving}>
          {m.account.saveProfile}
        </Button>
      </div>
    </form>
  );
}

function PasswordForm({
  saving,
  error,
  onChange,
}: {
  saving: boolean;
  error: PasswordChangeError | null;
  onChange: (change: PasswordChange) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});
  const empty = current === '' && next === '' && confirm === '';

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const found: { current?: string; next?: string; confirm?: string } = {};
        if (current === '') found.current = m.account.passwordCurrentRequired;
        if (next.length < MIN_PASSWORD) found.next = m.account.passwordMinimumError({ min: MIN_PASSWORD });
        else if (next === current) found.next = m.account.passwordSameAsCurrent;
        if (confirm !== next) found.confirm = m.account.passwordsDontMatch;
        setErrors(found);
        if (Object.keys(found).length > 0) return;
        onChange({ current, next });
      }}
    >
      <FormField label={m.account.currentPasswordLabel} error={errors.current ?? (error?.field === 'current' ? error.message : undefined)}>
        <PasswordInput
          autoComplete="current-password"
          value={current}
          onChange={(event) => {
            setCurrent(event.target.value);
          }}
        />
      </FormField>
      <FormField
        label={m.account.newPasswordLabel}
        help={m.account.passwordMinimumHelp({ min: MIN_PASSWORD })}
        error={errors.next ?? (error?.field === 'next' ? error.message : undefined)}
      >
        <PasswordInput
          autoComplete="new-password"
          value={next}
          onChange={(event) => {
            setNext(event.target.value);
          }}
        />
      </FormField>
      <FormField label={m.account.repeatNewPasswordLabel} error={errors.confirm}>
        <PasswordInput
          autoComplete="new-password"
          value={confirm}
          onChange={(event) => {
            setConfirm(event.target.value);
          }}
        />
      </FormField>
      <div className="flex justify-end">
        <Button type="submit" variant="outline" disabled={empty} loading={saving}>
          {m.account.changePassword}
        </Button>
      </div>
    </form>
  );
}

export function AccountSettingsScreen({
  state,
  account,
  profileStatus = 'idle',
  passwordStatus = 'idle',
  profileError = null,
  passwordError = null,
  passwordChangedAt = null,
  onSaveProfile,
  onChangePassword,
  onRetry,
}: AccountSettingsScreenProps) {
  return (
    <SettingsLayout section="account" description={m.account.screenDescription} busy={state === 'loading'}>
      {state === 'loading' ? (
        <div className="flex flex-col gap-6" aria-busy>
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="grid gap-4 md:grid-cols-5 md:gap-8">
              <div className="flex flex-col gap-2 md:col-span-2">
                <Skeleton className="h-5 w-24" />
                <Skeleton className="h-4 w-4/5" />
              </div>
              <div className="flex flex-col gap-3 md:col-span-3">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
              </div>
            </div>
          ))}
          <span className="sr-only">{m.account.loadingAccount}</span>
        </div>
      ) : null}

      {state === 'error' ? (
        <EmptyState
          kind="error"
          title={m.account.loadFailedTitle}
          description={m.account.loadFailedDescription}
          action={
            onRetry ? (
              <Button variant="outline" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            ) : null
          }
        />
      ) : null}

      {state === 'ready' && account ? (
        <>
          <FormSection id="account-profile" title={m.account.profileTitle} description={m.account.profileDescription}>
            <ProfileForm
              key={`${account.name}|${account.email}|${account.timeZone}|${account.locale}`}
              account={account}
              saving={profileStatus === 'saving'}
              error={profileError}
              onSave={onSaveProfile}
            />
          </FormSection>
          <FormSection
            id="account-password"
            title={m.account.passwordTitle}
            description={m.account.passwordDescription}
          >
            <PasswordForm key={passwordChangedAt ?? 'initial'} saving={passwordStatus === 'saving'} error={passwordError} onChange={onChangePassword} />
          </FormSection>
        </>
      ) : null}
    </SettingsLayout>
  );
}
