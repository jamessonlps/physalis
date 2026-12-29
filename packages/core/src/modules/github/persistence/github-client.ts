import type { PullRequestRef } from '@physalis/contracts';
import {
  errorMessageOf,
  failureKindOf,
  keptEtag,
  loginFromGithub,
  snapshotFromGithub,
  type GithubClient,
  type PullRequestFetch,
  type ViewerFetch,
} from '../domain/pull-requests.ts';

export const GITHUB_API_URL = 'https://api.github.com';
export const GITHUB_TIMEOUT_MS = 10_000;
const API_VERSION = '2022-11-28';

export interface GithubConfig {
  readonly apiUrl: string;
  readonly timeoutMs?: number;
}

function headersFor(token: string, etag: string | null): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'user-agent': 'physalis',
    'x-github-api-version': API_VERSION,
    ...(etag === null ? {} : { 'if-none-match': etag }),
  };
}

async function request(config: GithubConfig, path: string, token: string, etag: string | null): Promise<{ response: Response; json: unknown } | null> {
  try {
    const response = await fetch(`${config.apiUrl.replace(/\/+$/, '')}${path}`, {
      headers: headersFor(token, etag),
      signal: AbortSignal.timeout(config.timeoutMs ?? GITHUB_TIMEOUT_MS),
    });
    if (response.status === 403 || response.status === 429) return { response, json: errorMessageOf(await response.text()) };
    if (response.status !== 200) {
      await response.body?.cancel();
      return { response, json: null };
    }
    return { response, json: await response.json() };
  } catch {
    return null;
  }
}

export function createGithubClient(config: GithubConfig): GithubClient {
  return {
    viewer: async (token): Promise<ViewerFetch> => {
      const answer = await request(config, '/user', token, null);
      if (answer === null) return { kind: 'error' };
      if (answer.response.status === 401) return { kind: 'unauthorized' };
      const login = answer.response.status === 200 ? loginFromGithub(answer.json) : null;
      return login === null ? { kind: 'error' } : { kind: 'ok', login };
    },
    pullRequest: async (token, ref: PullRequestRef, etag): Promise<PullRequestFetch> => {
      const path = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}/pulls/${String(ref.number)}`;
      const answer = await request(config, path, token, etag);
      if (answer === null) return { kind: 'error' };
      const { response, json } = answer;
      if (response.status !== 200) {
        const signals = { remaining: response.headers.get('x-ratelimit-remaining'), retryAfter: response.headers.get('retry-after'), message: typeof json === 'string' ? json : null };
        return { kind: failureKindOf(response.status, signals) };
      }
      const snapshot = snapshotFromGithub(json, ref.number);
      return snapshot === null ? { kind: 'error' } : { kind: 'ok', etag: keptEtag(response.headers.get('etag')), snapshot };
    },
  };
}
