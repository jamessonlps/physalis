import {
  ChangePasswordResponse,
  MeResponse,
  FirstAccessStatus,
  type ChangePasswordInput,
  type UpdateProfileInput,
  type FirstAccessInput,
  type Locale,
} from '@physalis/contracts';

import type { ApiClient } from '../core/client';

export async function changePassword(client: ApiClient, input: ChangePasswordInput): Promise<ChangePasswordResponse> {
  return client.write({ method: 'POST', path: '/auth/password', body: input, schema: ChangePasswordResponse });
}

export interface ProfileRequest {
  name: string;
  email: string;
  timeZone: string;
  locale: Locale;
  currentPassword?: string;
}

export function profileBody(profile: ProfileRequest, currentEmail: string): UpdateProfileInput {
  const emailChanges = profile.email.trim().toLowerCase() !== currentEmail.trim().toLowerCase();
  return {
    name: profile.name,
    timezone: profile.timeZone,
    locale: profile.locale,
    ...(emailChanges ? { email: profile.email, ...(profile.currentPassword === undefined ? {} : { currentPassword: profile.currentPassword }) } : {}),
  };
}

export async function updateProfile(client: ApiClient, profile: ProfileRequest, currentEmail: string): Promise<MeResponse> {
  return client.write({ method: 'PATCH', path: '/me', body: profileBody(profile, currentEmail), schema: MeResponse });
}

export interface FirstAccessRequest {
  name: string;
  email: string;
  password: string;
  workspace: string;
  timeZone: string;
}

export async function firstAccess(client: ApiClient, request: FirstAccessRequest, locale: Locale): Promise<MeResponse> {
  const body: FirstAccessInput = {
    name: request.name,
    email: request.email,
    password: request.password,
    workspaceName: request.workspace,
    timezone: request.timeZone,
    locale,
  };
  return client.write({ method: 'POST', path: '/auth/first-access', body, schema: MeResponse });
}

export async function fetchFirstAccessOpen(client: ApiClient, signal?: AbortSignal): Promise<boolean> {
  const status = await client.read({ path: '/auth/first-access', schema: FirstAccessStatus, ...(signal === undefined ? {} : { signal }) });
  return status.open;
}
