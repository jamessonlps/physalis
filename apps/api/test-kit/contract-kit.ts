import type { AiRuntime, AiRuntimeResolver } from '@physalis/ai';
import type { ApiCore } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { createApp } from '../src/app.ts';
import type { BackupFolderBrowser, Clock } from '../src/platform/deps.ts';
import { asAiResolver, ORIGIN, TEST_AI } from './fake-core.ts';

export { createQueryEmbeddingPort } from '../src/modules/brain/query-embedding.ts';

export function createContractApp(core: ApiCore, clock: Clock, ai: AiRuntime | AiRuntimeResolver = TEST_AI, options: { readonly backupFolders?: BackupFolderBrowser } = {}) {
  return createApp({
    core,
    ai: asAiResolver(ai),
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger: createLogger({ level: 'silent' }),
    ...(options.backupFolders === undefined ? {} : { backupFolders: options.backupFolders }),
  });
}

export type ContractApp = ReturnType<typeof createContractApp>;

export function sessionTokenOf(response: Response): string {
  const cookie = response.headers.getSetCookie().find((header) => header.startsWith('physalis_session='));
  const token = cookie?.split(';')[0]?.slice('physalis_session='.length);
  if (token === undefined || token === '') throw new Error('the response does not set the session cookie');
  return token;
}

export const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

export async function loginOverHttp(app: ContractApp, email: string, password: string): Promise<string> {
  const response = await app.request('/auth/login', {
    method: 'POST',
    headers: { ...JSON_HEADERS, Origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 200) throw new Error(`the login should have returned 200, got ${String(response.status)}`);
  return sessionTokenOf(response);
}

export function createClient(app: ContractApp, token: string) {
  const headers = { Authorization: `Bearer ${token}` };
  const withBody = (method: string, key: string | undefined, body: unknown): RequestInit => ({
    method,
    headers: { ...JSON_HEADERS, ...headers, ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
    body: JSON.stringify(body),
  });
  return {
    get: (url: string): Promise<Response> => Promise.resolve(app.request(url, { headers })),
    post: (url: string, key: string | undefined, body: unknown): Promise<Response> => Promise.resolve(app.request(url, withBody('POST', key, body))),
    put: (url: string, key: string | undefined, body: unknown): Promise<Response> => Promise.resolve(app.request(url, withBody('PUT', key, body))),
    patch: (url: string, key: string | undefined, body: unknown): Promise<Response> => Promise.resolve(app.request(url, withBody('PATCH', key, body))),
    delete: (url: string, key: string): Promise<Response> =>
      Promise.resolve(app.request(url, { method: 'DELETE', headers: { ...headers, 'Idempotency-Key': key } })),
  };
}

export type ContractClient = ReturnType<typeof createClient>;
