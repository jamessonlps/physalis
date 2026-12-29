import type { MeResponse } from '@physalis/contracts';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { changePassword, firstAccess, updateProfile, type FirstAccessRequest, type ProfileRequest } from '../../api/endpoints/account';
import { firstAccessFailureOf, passwordChangeFailureOf, profileFailureOf } from '../../api/presenters/account';
import type { ApiClient } from '../../api/core/client';
import { setClockTimeZone } from '../../api/core/clock';
import { activeLocale, syncLocale } from '../../api/workflows/locale';
import { queryKeys } from '../../api/query-keys/index';
import type { AppMutations, DataHooks, OnboardingResult, PasswordChangeResult, ProfileSaveResult } from '../hook-types';
import { authProvidersQuery, firstAccessQuery } from '../session';
import { api } from '../source';
import { useActiveWorkspaceId, useMe } from './shared';

function adopt(queryClient: QueryClient, me: MeResponse): void {
  queryClient.setQueryData(queryKeys.me, me);
  setClockTimeZone(me.user.timezone);
}

export async function saveOwnProfile(queryClient: QueryClient, client: ApiClient, profile: ProfileRequest, currentEmail: string): Promise<ProfileSaveResult> {
  try {
    const me = await updateProfile(client, profile, currentEmail);
    adopt(queryClient, me);
    syncLocale(me.user.locale);
    return { ok: true };
  } catch (error) {
    return { ok: false, ...profileFailureOf(error) };
  }
}

export async function changeOwnPassword(
  queryClient: QueryClient,
  client: ApiClient,
  workspaceId: string | null,
  currentPassword: string,
  newPassword: string,
): Promise<PasswordChangeResult> {
  try {
    await changePassword(client, { currentPassword, newPassword });
  } catch (error) {
    return passwordChangeFailureOf(error);
  }
  if (workspaceId !== null) await queryClient.invalidateQueries({ queryKey: queryKeys.workspace(workspaceId) });
  return 'ok';
}

export async function completeFirstAccess(queryClient: QueryClient, client: ApiClient, request: FirstAccessRequest): Promise<OnboardingResult> {
  try {
    const me = await firstAccess(client, request, activeLocale);
    queryClient.removeQueries();
    adopt(queryClient, me);
    queryClient.setQueryData(queryKeys.firstAccess, false);
    return { kind: 'ok' };
  } catch (error) {
    return firstAccessFailureOf(error);
  }
}

export function useAccountMutations(): Pick<AppMutations, 'saveProfile' | 'changePassword' | 'completeOnboarding'> {
  const queryClient = useQueryClient();
  const currentEmail = useMe().data?.user.email ?? '';
  const workspaceId = useActiveWorkspaceId();
  return useMemo(
    () => ({
      saveProfile: (profile) => saveOwnProfile(queryClient, api, profile, currentEmail),
      changePassword: (currentPassword, newPassword) => changeOwnPassword(queryClient, api, workspaceId, currentPassword, newPassword),
      completeOnboarding: (request) => completeFirstAccess(queryClient, api, request),
    }),
    [queryClient, currentEmail, workspaceId],
  );
}

export const accountHooks: Pick<DataHooks, 'useFirstAccessOpen' | 'useGoogleSignInEnabled'> = {
  useFirstAccessOpen: () => useQuery(firstAccessQuery).data === true,
  useGoogleSignInEnabled: () => useQuery(authProvidersQuery).data?.google === true,
};
