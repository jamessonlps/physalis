import { AuthProviders } from '@physalis/contracts';

import type { ApiClient } from '../core/client';

export const GOOGLE_START_PATH = '/api/auth/google/start';

export async function fetchAuthProviders(client: ApiClient, signal?: AbortSignal): Promise<AuthProviders> {
  return client.read({ path: '/auth/providers', schema: AuthProviders, ...(signal === undefined ? {} : { signal }) });
}
