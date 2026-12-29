import type { GithubCredentialInfo, PullRequestSyncState, TaskPullRequest } from '@physalis/contracts';
import type { GithubCredentialView, PullRequestSync, TaskPullRequestRow } from '@physalis/ui';

const SYNC: Record<PullRequestSyncState, PullRequestSync> = {
  pending: 'pending',
  ok: 'ok',
  no_token: 'no-token',
  token_rejected: 'token-rejected',
  no_access: 'no-access',
  error: 'error',
};

export function toPullRequestRow(pullRequest: TaskPullRequest): TaskPullRequestRow {
  return {
    id: pullRequest.id,
    owner: pullRequest.owner,
    repo: pullRequest.repo,
    number: pullRequest.number,
    url: pullRequest.url,
    title: pullRequest.title,
    state: pullRequest.state,
    authorLogin: pullRequest.authorLogin,
    sync: SYNC[pullRequest.sync.state],
    checkedAt: pullRequest.sync.checkedAt,
  };
}

export function hasPendingPullRequest(pullRequests: readonly Pick<TaskPullRequest, 'sync'>[]): boolean {
  return pullRequests.some((pullRequest) => pullRequest.sync.state === 'pending');
}

export function toGithubCredentialView(credential: GithubCredentialInfo): GithubCredentialView {
  return { state: credential.state, login: credential.login, setAt: credential.setAt, checkedAt: credential.checkedAt };
}
