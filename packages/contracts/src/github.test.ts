import { describe, expect, it } from 'vitest';
import {
  CHANGE_KINDS,
  ChangeNotification,
  DOMAIN_RESOURCES,
  GITHUB_CREDENTIAL_STATES,
  GITHUB_STORED_CREDENTIAL_STATES,
  GITHUB_SYNC_QUEUE,
  GITHUB_TOKEN_MAX,
  GithubSettingsOutput,
  GithubSyncPayload,
  LINK_PULL_REQUEST_OPERATION,
  LinkPullRequestInput,
  parsePullRequestRef,
  PULL_REQUEST_STATES,
  PULL_REQUEST_SYNC_STATES,
  PULL_REQUEST_URL_MAX,
  pullRequestUrl,
  REMOVE_GITHUB_CREDENTIAL_OPERATION,
  SET_GITHUB_CREDENTIAL_OPERATION,
  SetGithubCredentialInput,
  TASK_PULL_REQUESTS_MAX,
  TaskPullRequest,
  TaskPullRequestsOutput,
  UNLINK_PULL_REQUEST_OPERATION,
} from './index.ts';

const WS = '019a0000-0000-7000-8000-000000004001';
const TASK = '019a0000-0000-7000-8000-000000004002';
const PR = '019a0000-0000-7000-8000-000000004003';
const AT = '2026-12-17T12:00:00.000Z';

const LINKED = {
  id: PR,
  taskId: TASK,
  owner: 'physalis',
  repo: 'app',
  number: 42,
  url: 'https://github.com/physalis/app/pull/42',
  title: 'Links PRs to tasks',
  state: 'open',
  authorLogin: 'octocat',
  mergedAt: null,
  sync: { state: 'ok', checkedAt: AT },
  linkedAt: AT,
};

describe('[contracts:github-pull-requests] pull requests of GitHub in the tasks', () => {
  it('[contracts:github-pull-requests] the constants, the states and the operations', () => {
    expect([TASK_PULL_REQUESTS_MAX, PULL_REQUEST_URL_MAX, GITHUB_TOKEN_MAX]).toEqual([50, 2048, 1024]);
    expect(PULL_REQUEST_STATES).toEqual(['draft', 'open', 'merged', 'closed']);
    expect(PULL_REQUEST_SYNC_STATES).toEqual(['pending', 'ok', 'no_token', 'token_rejected', 'no_access', 'error']);
    expect(GITHUB_CREDENTIAL_STATES).toEqual(['missing', 'pending', 'ok', 'rejected', 'unreadable']);
    expect(GITHUB_STORED_CREDENTIAL_STATES).toEqual(['pending', 'ok', 'rejected']);
    expect([SET_GITHUB_CREDENTIAL_OPERATION, REMOVE_GITHUB_CREDENTIAL_OPERATION, LINK_PULL_REQUEST_OPERATION, UNLINK_PULL_REQUEST_OPERATION]).toEqual([
      'set_github_credential',
      'remove_github_credential',
      'link_pull_request',
      'unlink_pull_request',
    ]);
    expect(DOMAIN_RESOURCES).toContain('pull_request');
  });

  it('[contracts:github-pull-request-ref] reads the link with or without the scheme, www and what comes after the number', () => {
    const ref = { owner: 'physalis', repo: 'app', number: 42 };
    for (const text of [
      'https://github.com/physalis/app/pull/42',
      'http://github.com/physalis/app/pull/42',
      'github.com/physalis/app/pull/42',
      'https://www.github.com/physalis/app/pull/42/',
      'https://github.com/physalis/app/pull/42/files',
      'https://github.com/physalis/app/pull/42/files?diff=split#r1',
      'https://github.com/physalis/app/pull/42#issuecomment-1',
      'https://GitHub.com/physalis/app/pull/42',
      '  physalis/app#42  ',
    ]) {
      expect(parsePullRequestRef(text), text).toEqual(ref);
    }
    expect(parsePullRequestRef('https://github.com/my-org/repo.name_x/pull/7')).toEqual({ owner: 'my-org', repo: 'repo.name_x', number: 7 });
  });

  it('[contracts:github-pull-request-ref] refuses another host, an issue, an invalid owner, repository or number', () => {
    for (const text of [
      '',
      'https://gitlab.com/physalis/app/pull/42',
      'https://github.com.evil.io/physalis/app/pull/42',
      'https://github.com/physalis/app/issues/42',
      'https://github.com/physalis/app/pull/0',
      'https://github.com/physalis/app/pull/abc',
      'https://github.com/physalis/app/pull/99999999999',
      'https://github.com/-bad/app/pull/1',
      'https://github.com/bad-/app/pull/1',
      'https://github.com/a--b/app/pull/1',
      'https://github.com/physalis/../pull/1',
      'https://github.com/physalis/app/pull/42 extra',
      'physalis/app#0',
      'physalis#1',
      'physalis/app/x#1',
    ]) {
      expect(parsePullRequestRef(text), text).toBeNull();
    }
  });

  it('[contracts:github-pull-request-ref] the canonical link', () => {
    expect(pullRequestUrl({ owner: 'physalis', repo: 'app', number: 42 })).toBe('https://github.com/physalis/app/pull/42');
  });

  it('[contracts:github-pull-requests] the inputs and outputs', () => {
    expect(LinkPullRequestInput.safeParse({ url: 'physalis/app#1' }).success).toBe(true);
    expect(LinkPullRequestInput.safeParse({ url: '' }).success).toBe(false);
    expect(LinkPullRequestInput.safeParse({ url: 'x', extra: 1 }).success).toBe(false);
    expect(SetGithubCredentialInput.safeParse({ token: 'ghp_x' }).success).toBe(true);
    expect(SetGithubCredentialInput.safeParse({ token: 'x'.repeat(GITHUB_TOKEN_MAX + 1) }).success).toBe(false);
    expect(TaskPullRequest.parse(LINKED)).toEqual(LINKED);
    const pending = { ...LINKED, title: null, state: null, authorLogin: null, sync: { state: 'pending', checkedAt: null } };
    expect(TaskPullRequest.parse(pending)).toEqual(pending);
    expect(TaskPullRequest.safeParse({ ...LINKED, state: 'reopened' }).success).toBe(false);
    expect(TaskPullRequestsOutput.parse({ taskId: TASK, items: [LINKED] }).items).toHaveLength(1);
    const settings = { secretsKey: 'configured', credential: { state: 'ok', login: 'octocat', setAt: AT, checkedAt: AT } };
    expect(GithubSettingsOutput.parse(settings)).toEqual(settings);
  });

  it('[contracts:github-pull-requests] the queue and the real-time notice', () => {
    expect(GITHUB_SYNC_QUEUE).toBe('github-sync');
    expect(GithubSyncPayload.safeParse({ version: 1, workspaceId: WS }).success).toBe(true);
    expect(GithubSyncPayload.safeParse({ version: 1, workspaceId: WS, extra: 1 }).success).toBe(false);
    expect(CHANGE_KINDS).toContain('github');
    expect(ChangeNotification.parse({ v: 1, ws: WS, kind: 'github', id: TASK })).toEqual({ v: 1, ws: WS, kind: 'github', id: TASK });
  });
});
