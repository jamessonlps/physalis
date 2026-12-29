import type { GithubCredentialWrite, TaskPullRequest, UnlinkPullRequestResponse } from '@physalis/contracts';

export interface GithubCredentialWriteResult {
  readonly response: GithubCredentialWrite;
  readonly replayed: boolean;
}

export interface LinkPullRequestResult {
  readonly response: TaskPullRequest;
  readonly replayed: boolean;
}

export interface UnlinkPullRequestResult {
  readonly response: UnlinkPullRequestResponse;
  readonly replayed: boolean;
}
