import './zod-runtime.ts';
import { z } from 'zod';
import { PullRequestId, TaskId } from './ids.ts';
import { IsoDateTime } from './tasks.ts';

export const TASK_PULL_REQUESTS_MAX = 50;
export const PULL_REQUEST_URL_MAX = 2048;
export const GITHUB_TOKEN_MAX = 1024;
export const GITHUB_HOST = 'github.com';

export const SET_GITHUB_CREDENTIAL_OPERATION = 'set_github_credential';
export const REMOVE_GITHUB_CREDENTIAL_OPERATION = 'remove_github_credential';
export const LINK_PULL_REQUEST_OPERATION = 'link_pull_request';
export const UNLINK_PULL_REQUEST_OPERATION = 'unlink_pull_request';

export const PULL_REQUEST_STATES = ['draft', 'open', 'merged', 'closed'] as const;
export const PullRequestState = z.enum(PULL_REQUEST_STATES);
export type PullRequestState = z.infer<typeof PullRequestState>;

export const PULL_REQUEST_SYNC_STATES = ['pending', 'ok', 'no_token', 'token_rejected', 'no_access', 'error'] as const;
export const PullRequestSyncState = z.enum(PULL_REQUEST_SYNC_STATES);
export type PullRequestSyncState = z.infer<typeof PullRequestSyncState>;

export const GithubOwner = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/);
export const GithubRepo = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/)
  .refine((name) => name !== '.' && name !== '..');
export const PullRequestNumber = z.int().min(1).max(2_147_483_647);

export interface PullRequestRef {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
}

const URL_FORM = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)\/([^/?#\s]+)\/pull\/([0-9]+)(?:[/?#]\S*)?$/i;
const SHORT_FORM = /^([^/\s#]+)\/([^/\s#]+)#([0-9]+)$/;

export function parsePullRequestRef(text: string): PullRequestRef | null {
  const trimmed = text.trim();
  const match = URL_FORM.exec(trimmed) ?? SHORT_FORM.exec(trimmed);
  if (match === null) return null;
  const [, owner, repo, digits] = match;
  const number = Number(digits);
  if (!GithubOwner.safeParse(owner).success || !GithubRepo.safeParse(repo).success || !PullRequestNumber.safeParse(number).success) return null;
  return { owner: String(owner), repo: String(repo), number };
}

export function pullRequestUrl(ref: PullRequestRef): string {
  return `https://${GITHUB_HOST}/${ref.owner}/${ref.repo}/pull/${String(ref.number)}`;
}

export const LinkPullRequestInput = z.strictObject({
  url: z.string().min(1).max(PULL_REQUEST_URL_MAX).describe('The link of the pull request (https://github.com/owner/repo/pull/123) or owner/repo#123.'),
});
export type LinkPullRequestInput = z.infer<typeof LinkPullRequestInput>;

export const PullRequestSync = z.strictObject({ state: PullRequestSyncState, checkedAt: IsoDateTime.nullable() });
export type PullRequestSync = z.infer<typeof PullRequestSync>;

export const TaskPullRequest = z.strictObject({
  id: PullRequestId,
  taskId: TaskId,
  owner: GithubOwner,
  repo: GithubRepo,
  number: PullRequestNumber,
  url: z.url(),
  title: z.string().nullable(),
  state: PullRequestState.nullable(),
  authorLogin: z.string().nullable(),
  mergedAt: IsoDateTime.nullable(),
  sync: PullRequestSync,
  linkedAt: IsoDateTime,
});
export type TaskPullRequest = z.infer<typeof TaskPullRequest>;

export const TaskPullRequestsOutput = z.strictObject({ taskId: TaskId, items: z.array(TaskPullRequest).max(TASK_PULL_REQUESTS_MAX) });
export type TaskPullRequestsOutput = z.infer<typeof TaskPullRequestsOutput>;

export const LinkPullRequestResponse = TaskPullRequest;
export type LinkPullRequestResponse = TaskPullRequest;

export const UnlinkPullRequestResponse = z.strictObject({ id: PullRequestId });
export type UnlinkPullRequestResponse = z.infer<typeof UnlinkPullRequestResponse>;

export const GITHUB_CREDENTIAL_STATES = ['missing', 'pending', 'ok', 'rejected', 'unreadable'] as const;
export const GithubCredentialState = z.enum(GITHUB_CREDENTIAL_STATES);
export type GithubCredentialState = z.infer<typeof GithubCredentialState>;

export const GITHUB_STORED_CREDENTIAL_STATES = ['pending', 'ok', 'rejected'] as const;

export const GithubCredentialInfo = z.strictObject({
  state: GithubCredentialState,
  login: z.string().nullable(),
  setAt: IsoDateTime.nullable(),
  checkedAt: IsoDateTime.nullable(),
});
export type GithubCredentialInfo = z.infer<typeof GithubCredentialInfo>;

export const GithubSettingsOutput = z.strictObject({ secretsKey: z.enum(['configured', 'missing']), credential: GithubCredentialInfo });
export type GithubSettingsOutput = z.infer<typeof GithubSettingsOutput>;

export const SetGithubCredentialInput = z.strictObject({ token: z.string().min(1).max(GITHUB_TOKEN_MAX) });
export type SetGithubCredentialInput = z.infer<typeof SetGithubCredentialInput>;

export const GithubCredentialWrite = z.strictObject({ setAt: IsoDateTime.nullable() });
export type GithubCredentialWrite = z.infer<typeof GithubCredentialWrite>;
