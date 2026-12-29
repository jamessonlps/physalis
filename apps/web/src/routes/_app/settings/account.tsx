import { m } from '@physalis/i18n';
import { AccountSettingsScreen, toast, type PasswordChangeError, type ProfileError } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';

import { tooManyPasswordText } from '../../../api/presenters/account';
import { screenStateOf, useAccount, useAppMutations, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/account')({ component: AccountRoute });

const WRONG_PASSWORD = m.account.wrongCurrentPassword;

function AccountRoute() {
  const account = useAccount();
  const mutations = useAppMutations();
  const retry = useRetry();
  const [profileStatus, setProfileStatus] = useState<'idle' | 'saving'>('idle');
  const [profileError, setProfileError] = useState<ProfileError | null>(null);
  const [passwordStatus, setPasswordStatus] = useState<'idle' | 'saving'>('idle');
  const [passwordError, setPasswordError] = useState<PasswordChangeError | null>(null);
  const [passwordChangedAt, setPasswordChangedAt] = useState<string | null>(null);

  return (
    <AccountSettingsScreen
      state={screenStateOf(account)}
      account={account.data ?? null}
      profileStatus={profileStatus}
      profileError={profileError}
      passwordStatus={passwordStatus}
      passwordError={passwordError}
      passwordChangedAt={passwordChangedAt}
      onRetry={retry}
      onSaveProfile={(profile) => {
        setProfileStatus('saving');
        setProfileError(null);
        void mutations.saveProfile(profile).then((result) => {
          setProfileStatus('idle');
          if (result.ok) {
            toast.success(m.account.profileSaved, { description: `${profile.name}, ${profile.email}` });
            return;
          }
          if (result.field === null) {
            toast.error(m.account.profileNotSaved, { description: result.message });
            return;
          }
          setProfileError({ field: result.field, message: result.message });
        });
      }}
      onChangePassword={(change) => {
        setPasswordStatus('saving');
        setPasswordError(null);
        void mutations.changePassword(change.current, change.next).then((result) => {
          setPasswordStatus('idle');
          if (result === 'ok') {
            setPasswordChangedAt(new Date().toISOString());
            toast.success(m.account.passwordChanged, {
              description: m.account.passwordChangedDescription,
            });
            return;
          }
          if (result === 'wrong-password') {
            setPasswordError({ field: 'current', message: WRONG_PASSWORD });
            return;
          }
          if (result === 'same-password') {
            setPasswordError({ field: 'next', message: m.account.passwordSameAsCurrent });
            return;
          }
          if (result === 'unavailable') {
            toast.error(m.account.passwordNotChanged, { description: m.account.passwordNoResponse });
            return;
          }
          setPasswordError({ field: 'current', message: tooManyPasswordText(result.retryAfterMinutes) });
        });
      }}
    />
  );
}
