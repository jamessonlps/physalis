import {
  LinkPullRequestInput,
  parsePullRequestRef,
  PullRequestId,
  SetGithubCredentialInput,
  TaskId,
  validation,
  type GithubCredentialInfo,
  type PullRequestRef,
  type PullRequestState,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

export type NormalizedLinkPullRequest = {
  readonly taskId: TaskId;
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
};

export function normalizeLinkPullRequestInput(taskId: unknown, value: unknown): NormalizedLinkPullRequest {
  const id = parseOrFail(TaskId, taskId, ['taskId']);
  const parsed = parseOrFail(LinkPullRequestInput, value);
  const ref = parsePullRequestRef(parsed.url);
  if (ref === null) throw new DomainFailure(validation([{ path: ['url'], code: 'invalid_pull_request_url' }]));
  return { taskId: id, owner: ref.owner, repo: ref.repo, number: ref.number };
}

export type NormalizedUnlinkPullRequest = {
  readonly taskId: TaskId;
  readonly pullRequestId: PullRequestId;
};

export function normalizeUnlinkPullRequestInput(taskId: unknown, pullRequestId: unknown): NormalizedUnlinkPullRequest {
  return { taskId: parseOrFail(TaskId, taskId, ['taskId']), pullRequestId: parseOrFail(PullRequestId, pullRequestId, ['pullRequestId']) };
}

const TOKEN_TEXT = /^[\x21-\x7e]+$/;

export function normalizeGithubToken(value: unknown): string {
  const { token } = parseOrFail(SetGithubCredentialInput, value);
  if (!TOKEN_TEXT.test(token)) throw new DomainFailure(validation([{ path: ['token'], code: 'invalid_token' }]));
  return token;
}

export interface GithubPullRequestFacts {
  readonly state: 'open' | 'closed';
  readonly draft: boolean;
  readonly mergedAt: string | null;
}

export function pullRequestStateOf(facts: GithubPullRequestFacts): PullRequestState {
  if (facts.mergedAt !== null) return 'merged';
  if (facts.state === 'closed') return 'closed';
  return facts.draft ? 'draft' : 'open';
}

export interface PullRequestSnapshot {
  readonly title: string;
  readonly state: PullRequestState;
  readonly authorLogin: string | null;
  readonly mergedAt: string | null;
  readonly updatedAt: string | null;
}

export const PULL_REQUEST_TITLE_MAX = 1000;
const LOGIN = /^[A-Za-z0-9-]{1,39}(\[bot\])?$/;
const Instant = z.iso.datetime({ offset: true });

const GithubPullRequestJson = z.object({
  title: z.string(),
  state: z.enum(['open', 'closed']),
  draft: z.boolean().optional(),
  merged_at: Instant.nullable().optional(),
  updated_at: Instant.nullable().optional(),
  user: z.object({ login: z.string() }).nullable().optional(),
});

export function storableText(text: string): string {
  return text.replaceAll('\u0000', '');
}

function utc(instant: string | null | undefined): string | null {
  return instant === null || instant === undefined ? null : new Date(instant).toISOString();
}

export function snapshotFromGithub(json: unknown, number: number): PullRequestSnapshot | null {
  const parsed = GithubPullRequestJson.safeParse(json);
  if (!parsed.success) return null;
  const pr = parsed.data;
  const mergedAt = utc(pr.merged_at);
  const title = storableText(pr.title).trim().slice(0, PULL_REQUEST_TITLE_MAX);
  const login = pr.user === null || pr.user === undefined ? null : storableText(pr.user.login);
  return {
    title: title === '' ? `#${String(number)}` : title,
    state: pullRequestStateOf({ state: pr.state, draft: pr.draft ?? false, mergedAt }),
    authorLogin: login !== null && LOGIN.test(login) ? login : null,
    mergedAt,
    updatedAt: utc(pr.updated_at),
  };
}

export type PullRequestFetch =
  | { readonly kind: 'ok'; readonly etag: string | null; readonly snapshot: PullRequestSnapshot }
  | { readonly kind: 'not_modified' }
  | { readonly kind: 'no_access' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'error' };

export type ViewerFetch = { readonly kind: 'ok'; readonly login: string } | { readonly kind: 'unauthorized' } | { readonly kind: 'error' };

export interface GithubClient {
  viewer(token: string): Promise<ViewerFetch>;
  pullRequest(token: string, ref: PullRequestRef, etag: string | null): Promise<PullRequestFetch>;
}

export interface RateLimitSignals {
  readonly remaining: string | null;
  readonly retryAfter: string | null;
  readonly message: string | null;
}

const RATE_LIMIT_MESSAGE = /rate limit/i;

export function failureKindOf(status: number, signals: RateLimitSignals): 'not_modified' | 'no_access' | 'unauthorized' | 'rate_limited' | 'error' {
  if (status === 304) return 'not_modified';
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  if (status === 403 && (signals.remaining === '0' || signals.retryAfter !== null || (signals.message !== null && RATE_LIMIT_MESSAGE.test(signals.message)))) {
    return 'rate_limited';
  }
  if (status === 403 || status === 404 || status === 410 || status === 451) return 'no_access';
  return 'error';
}

export function errorMessageOf(body: string): string | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = z.object({ message: z.string() }).safeParse(json);
  return parsed.success ? parsed.data.message : null;
}

export const ETAG_MAX = 200;

export function keptEtag(etag: string | null): string | null {
  return etag === null || etag.length === 0 || etag.length > ETAG_MAX ? null : etag;
}

export function loginFromGithub(json: unknown): string | null {
  const parsed = z.object({ login: z.string() }).safeParse(json);
  return parsed.success && LOGIN.test(parsed.data.login) && !parsed.data.login.endsWith('[bot]') ? parsed.data.login : null;
}

export const OPEN_REFRESH_MINUTES = 5;
export const CLOSED_REFRESH_MINUTES = 60;
export const FAILED_RETRY_MINUTES = 30;
export const GITHUB_SYNC_BATCH = 100;

export const GITHUB_SYNC_BUDGET_MS = 10 * 60_000;

export function withinBudget(startedAt: number, at: number, budgetMs: number): boolean {
  return at - startedAt < budgetMs;
}

export type StoredCredentialState = 'pending' | 'ok' | 'rejected';

export function credentialInfoOf(
  row: { readonly state: StoredCredentialState; readonly login: string | null; readonly setAt: Date; readonly checkedAt: Date | null } | undefined,
  readable: boolean,
): GithubCredentialInfo {
  if (row === undefined) return { state: 'missing', login: null, setAt: null, checkedAt: null };
  const checkedAt = row.checkedAt === null || row.state === 'pending' ? null : row.checkedAt.toISOString();
  return { state: readable ? row.state : 'unreadable', login: row.login, setAt: row.setAt.toISOString(), checkedAt };
}
