import { m } from '@physalis/i18n';

import { formatDateTime, formatRelativeTime } from '#lib/format';
import type { CategoryColor, GithubCredentialView, PullRequestState, PullRequestSync, TaskPullRequestRow } from '#lib/domain';

export const PULL_REQUESTS_TITLE = m.github.pullRequests;
export const EDIT_PULL_REQUESTS_LABEL = m.github.editPullRequests;
export const PULL_REQUESTS_EMPTY = m.github.noPullRequests;
export const PULL_REQUESTS_ERROR = m.github.pullRequestsLoadFailed;
export const PULL_REQUEST_FIELD_LABEL = m.github.linkFieldLabel;
export const PULL_REQUEST_FIELD_HELP = m.github.linkFieldHelp;
export const PULL_REQUEST_FIELD_PLACEHOLDER = m.github.linkFieldPlaceholder;

export const PULL_REQUEST_STATE_LABEL: Record<PullRequestState, string> = {
  draft: m.github.stateDraft,
  open: m.github.stateOpen,
  merged: m.github.stateMerged,
  closed: m.github.stateClosed,
};

export const PULL_REQUEST_STATE_COLOR: Record<PullRequestState, CategoryColor> = {
  draft: 'gray',
  open: 'green',
  merged: 'purple',
  closed: 'red',
};

export function pullRequestLabel(row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'number'>): string {
  return `${row.owner}/${row.repo}#${String(row.number)}`;
}

export function unlinkPullRequestLabel(row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'number'>): string {
  return m.github.unlinkLabel({ label: pullRequestLabel(row) });
}

export function pullRequestTitle(row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'number' | 'title'>): string {
  return row.title === null || row.title.trim() === '' ? pullRequestLabel(row) : row.title;
}

export interface PullRequestSyncNotice {
  text: string;
  tone: 'muted' | 'warning' | 'error';
  action: string | null;
}

const SYNC_NOTICE: Record<Exclude<PullRequestSync, 'ok'>, PullRequestSyncNotice> = {
  pending: { text: m.github.syncPending, tone: 'muted', action: null },
  'no-token': { text: m.github.syncNoToken, tone: 'warning', action: m.github.syncNoTokenAction },
  'token-rejected': { text: m.github.syncTokenRejected, tone: 'error', action: m.github.syncTokenRejectedAction },
  'no-access': { text: m.github.syncNoAccess, tone: 'warning', action: null },
  error: { text: m.github.syncError, tone: 'muted', action: null },
};

export function pullRequestSyncNotice(sync: PullRequestSync): PullRequestSyncNotice | null {
  return sync === 'ok' ? null : SYNC_NOTICE[sync];
}

export function pullRequestMeta(
  row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'number' | 'title' | 'authorLogin' | 'checkedAt'>,
  now: string,
): string {
  const label = pullRequestLabel(row);
  const parts = pullRequestTitle(row) === label ? [] : [label];
  if (row.authorLogin !== null) parts.push(m.github.byAuthor({ login: row.authorLogin }));
  if (row.checkedAt !== null) parts.push(m.github.readAgo({ time: formatRelativeTime(row.checkedAt, now) }));
  return parts.join(' · ');
}

export type PullRequestsBody = 'loading' | 'error' | 'empty' | 'list';

export function pullRequestsBody(state: 'loading' | 'ready' | 'error', itemCount: number): PullRequestsBody {
  if (state === 'loading') return 'loading';
  if (state === 'error') return 'error';
  return itemCount === 0 ? 'empty' : 'list';
}

export function showPullRequestsProperty(group: { state: 'loading' | 'ready' | 'error'; itemCount: number; canLink: boolean } | undefined): boolean {
  if (group === undefined) return false;
  return group.itemCount > 0 || group.state !== 'ready' || group.canLink;
}

export const PULL_REQUEST_CHIPS_MAX = 3;

export function splitPullRequestChips<T>(items: readonly T[], max: number = PULL_REQUEST_CHIPS_MAX): { shown: T[]; hidden: T[] } {
  return { shown: items.slice(0, max), hidden: items.slice(max) };
}

export function pullRequestNumberLabel(row: Pick<TaskPullRequestRow, 'number'>): string {
  return `#${String(row.number)}`;
}

export function pullRequestChipText(row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'title'>): string {
  return row.title === null || row.title.trim() === '' ? `${row.owner}/${row.repo}` : row.title;
}

export function pullRequestChipLabel(row: Pick<TaskPullRequestRow, 'owner' | 'repo' | 'number' | 'title' | 'state' | 'sync'>): string {
  const title = pullRequestTitle(row);
  const link = m.github.opensInNewTab;
  const head = row.state === null ? title : `${title}, ${PULL_REQUEST_STATE_LABEL[row.state].toLowerCase()}`;
  const notice = pullRequestChipAlert(row.sync) === null ? null : pullRequestSyncNotice(row.sync);
  return notice === null ? `${head} ${link}` : `${head}. ${notice.text} ${link}`;
}

export function pullRequestChipAlert(sync: PullRequestSync): 'warning' | 'error' | null {
  const notice = pullRequestSyncNotice(sync);
  return notice === null || notice.tone === 'muted' ? null : notice.tone;
}

export function morePullRequestsLabel(count: number): string {
  return m.github.moreLabel({ count });
}

export function githubCredentialStatus(credential: GithubCredentialView, secretsKeyMissing = false): { text: string; hint: string | null } {
  switch (credential.state) {
    case 'missing':
      return { text: m.github.statusNoToken, hint: m.github.statusNoTokenHint };
    case 'pending':
      return { text: m.github.statusChecking, hint: m.github.statusCheckingHint };
    case 'ok':
      return {
        text: credential.login === null ? m.github.statusConnected : m.github.statusConnectedAs({ login: credential.login }),
        hint: credential.setAt === null ? null : m.github.statusSavedAt({ date: formatDateTime(credential.setAt) }),
      };
    case 'rejected':
      return { text: m.github.statusRejected, hint: m.github.statusRejectedHint };
    case 'unreadable':
      return {
        text: m.github.statusUnreadable,
        hint: secretsKeyMissing ? m.github.statusUnreadableNoKey : m.github.statusUnreadableOtherKey,
      };
  }
}

export function githubCredentialSetLabel(credential: GithubCredentialView): string {
  return credential.state === 'missing' ? m.github.setTokenLabel : m.github.replaceTokenLabel;
}

export function githubCredentialRemovable(credential: GithubCredentialView): boolean {
  return credential.state !== 'missing';
}

export function githubCredentialTone(credential: GithubCredentialView): 'ok' | 'muted' | 'error' {
  if (credential.state === 'ok') return 'ok';
  return credential.state === 'rejected' || credential.state === 'unreadable' ? 'error' : 'muted';
}

export const GITHUB_NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';
