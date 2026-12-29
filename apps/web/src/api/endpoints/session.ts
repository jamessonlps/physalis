import { MeResponse, LoginInput, HealthResponse } from '@physalis/contracts';

import { NO_CONTENT, type ApiClient } from '../core/client';

export interface Credentials {
  email: string;
  password: string;
}

export async function login(client: ApiClient, credentials: Credentials): Promise<MeResponse> {
  const body: LoginInput = { email: credentials.email, password: credentials.password };
  return client.write({ method: 'POST', path: '/auth/login', body, schema: MeResponse });
}

export async function fetchMe(client: ApiClient, signal?: AbortSignal): Promise<MeResponse> {
  return client.read({ path: '/me', schema: MeResponse, ...(signal === undefined ? {} : { signal }) });
}

export async function logout(client: ApiClient): Promise<void> {
  await client.write({ method: 'POST', path: '/auth/logout', schema: NO_CONTENT });
}

export async function checkHealth(client: ApiClient): Promise<boolean> {
  try {
    await client.read({ path: '/health', schema: HealthResponse });
    return true;
  } catch {
    return false;
  }
}
