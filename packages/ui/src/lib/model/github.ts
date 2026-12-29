export type PullRequestState = 'draft' | 'open' | 'merged' | 'closed';

export type PullRequestSync = 'pending' | 'ok' | 'no-token' | 'token-rejected' | 'no-access' | 'error';

export interface TaskPullRequestRow {
  id: string;
  owner: string;
  repo: string;
  number: number;
  url: string;
  title: string | null;
  state: PullRequestState | null;
  authorLogin: string | null;
  sync: PullRequestSync;
  checkedAt: string | null;
}

export type GithubCredentialState = 'missing' | 'pending' | 'ok' | 'rejected' | 'unreadable';

export interface GithubCredentialView {
  state: GithubCredentialState;
  login: string | null;
  setAt: string | null;
  checkedAt: string | null;
}
