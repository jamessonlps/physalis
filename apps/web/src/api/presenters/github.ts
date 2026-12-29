import { m } from '@physalis/i18n';
import { GITHUB_TOKEN_MAX, TASK_PULL_REQUESTS_MAX } from '@physalis/contracts';

import { isApiError } from '../core/errors';

export type PullRequestLinkResult = 'ok' | 'invalid' | 'already-linked' | 'limit' | 'task-archived' | 'missing' | 'failed';

export function pullRequestLinkFailureOf(error: unknown): Exclude<PullRequestLinkResult, 'ok'> {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'not-found') return 'missing';
  if (error.kind !== 'validation') return 'failed';
  const codes = error.issues.map((issue) => issue.code);
  if (codes.includes('already_linked')) return 'already-linked';
  if (codes.includes('pull_requests_limit')) return 'limit';
  if (codes.includes('task_archived')) return 'task-archived';
  return 'invalid';
}

export function pullRequestLinkRefusalText(result: Exclude<PullRequestLinkResult, 'ok'>): string {
  switch (result) {
    case 'invalid':
      return m.github.invalidLink;
    case 'already-linked':
      return m.github.alreadyLinked;
    case 'limit':
      return m.github.linkedLimit({ max: TASK_PULL_REQUESTS_MAX });
    case 'task-archived':
      return m.github.taskArchivedLink;
    case 'missing':
      return m.github.taskMissing;
    case 'failed':
      return m.github.linkFailed;
  }
}

export type PullRequestUnlinkResult = 'ok' | 'already-unlinked' | 'task-archived' | 'missing' | 'failed';

export function pullRequestUnlinkFailureOf(error: unknown): Exclude<PullRequestUnlinkResult, 'ok'> {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'not-found') return error.resource === 'pull_request' ? 'already-unlinked' : 'missing';
  if (error.kind === 'validation' && error.issues.some((issue) => issue.code === 'task_archived')) return 'task-archived';
  return 'failed';
}

export function pullRequestUnlinkedToast(label: string): { title: string; description: string } {
  return { title: m.github.unlinkedToastTitle, description: label };
}

export const PULL_REQUEST_UNLINK_FAILED_TITLE = m.github.unlinkFailedTitle;

export function pullRequestUnlinkRefusalText(result: Exclude<PullRequestUnlinkResult, 'ok' | 'already-unlinked'>): string {
  switch (result) {
    case 'task-archived':
      return m.github.taskArchivedUnlink;
    case 'missing':
      return m.github.taskMissing;
    case 'failed':
      return m.github.unlinkFailed;
  }
}

export type GithubCredentialResult = 'ok' | 'secrets-unavailable' | 'invalid' | 'failed';

export function githubCredentialFailureOf(error: unknown): Exclude<GithubCredentialResult, 'ok'> {
  if (!isApiError(error)) return 'failed';
  if (error.kind === 'unavailable' && error.issues.some((issue) => issue.code === 'secrets_unavailable')) return 'secrets-unavailable';
  if (error.kind === 'validation') return 'invalid';
  return 'failed';
}

export function githubCredentialFailureText(result: Exclude<GithubCredentialResult, 'ok'>, action: 'save' | 'remove'): string {
  switch (result) {
    case 'secrets-unavailable':
      return m.github.secretsUnavailable;
    case 'invalid':
      return m.github.tokenInvalid({ max: GITHUB_TOKEN_MAX });
    case 'failed':
      return action === 'save' ? m.github.tokenNotSaved : m.github.tokenNotRemoved;
  }
}
