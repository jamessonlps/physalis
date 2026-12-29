import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  credentialInfoOf,
  errorMessageOf,
  ETAG_MAX,
  failureKindOf,
  GITHUB_SYNC_BUDGET_MS,
  keptEtag,
  loginFromGithub,
  normalizeGithubToken,
  normalizeLinkPullRequestInput,
  normalizeUnlinkPullRequestInput,
  PULL_REQUEST_TITLE_MAX,
  pullRequestStateOf,
  snapshotFromGithub,
  storableText,
  withinBudget,
} from './pull-requests.ts';

const TASK = '019a0000-0000-7000-8000-000000000001';
const PR = '019a0000-0000-7000-8000-000000000002';

function issuesOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues.map((issue) => ({ path: issue.path, code: issue.code }));
    throw error;
  }
  throw new Error('expected a validation failure');
}

describe('[core:github-normalize] the link, the unlink and the token', () => {
  it('[core:github-normalize] reads the link of the pull request, keeping the case, and validates the task', () => {
    expect(normalizeLinkPullRequestInput(TASK, { url: 'https://github.com/Physalis/App/pull/42/files' })).toEqual({ taskId: TASK, owner: 'Physalis', repo: 'App', number: 42 });
    expect(normalizeLinkPullRequestInput(TASK, { url: 'physalis/app#7' })).toEqual({ taskId: TASK, owner: 'physalis', repo: 'app', number: 7 });
    expect(issuesOf(() => normalizeLinkPullRequestInput(TASK, { url: 'https://gitlab.com/a/b/-/merge_requests/1' }))).toEqual([{ path: ['url'], code: 'invalid_pull_request_url' }]);
    expect(issuesOf(() => normalizeLinkPullRequestInput('TASK-1', { url: 'a/b#1' }))).toEqual([{ path: ['taskId'], code: 'invalid_format' }]);
  });

  it('[core:github-normalize] the unlink takes the ids of the task and of the pull request', () => {
    expect(normalizeUnlinkPullRequestInput(TASK, PR)).toEqual({ taskId: TASK, pullRequestId: PR });
    expect(issuesOf(() => normalizeUnlinkPullRequestInput(TASK, 'x'))).toEqual([{ path: ['pullRequestId'], code: 'invalid_format' }]);
  });

  it('[core:github-normalize] the token is printable text without spaces; it is never trimmed', () => {
    expect(normalizeGithubToken({ token: 'github_pat_11ABC' })).toBe('github_pat_11ABC');
    expect(issuesOf(() => normalizeGithubToken({ token: ' ghp_abc' }))).toEqual([{ path: ['token'], code: 'invalid_token' }]);
    expect(issuesOf(() => normalizeGithubToken({ token: 'ghp_é' }))).toEqual([{ path: ['token'], code: 'invalid_token' }]);
  });
});

describe('[core:github-pull-request-state] the state shown and the snapshot read from GitHub', () => {
  it('[core:github-pull-request-state] merged wins over closed, and an open draft is draft', () => {
    expect(pullRequestStateOf({ state: 'open', draft: false, mergedAt: null })).toBe('open');
    expect(pullRequestStateOf({ state: 'open', draft: true, mergedAt: null })).toBe('draft');
    expect(pullRequestStateOf({ state: 'closed', draft: true, mergedAt: null })).toBe('closed');
    expect(pullRequestStateOf({ state: 'closed', draft: false, mergedAt: '2026-12-01T10:00:00Z' })).toBe('merged');
  });

  it('[core:github-pull-request-state] reads the title, the author and the instants in UTC; ignores the rest of the JSON', () => {
    const json = {
      title: '  Fix the login  ',
      state: 'closed',
      draft: false,
      merged_at: '2026-12-01T07:00:00-03:00',
      updated_at: '2026-12-01T10:05:00Z',
      user: { login: 'dependabot[bot]' },
      body: 'ignored',
    };
    expect(snapshotFromGithub(json, 9)).toEqual({
      title: 'Fix the login',
      state: 'merged',
      authorLogin: 'dependabot[bot]',
      mergedAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:05:00.000Z',
    });
  });

  it('[core:github-pull-request-state] an empty title becomes the number, a long one is cut, an odd login is dropped, and what is not a pull request is null', () => {
    expect(snapshotFromGithub({ title: ' ', state: 'open', user: null }, 12)).toEqual({ title: '#12', state: 'open', authorLogin: null, mergedAt: null, updatedAt: null });
    expect(snapshotFromGithub({ title: 'x'.repeat(PULL_REQUEST_TITLE_MAX + 5), state: 'open', user: { login: 'name with space' } }, 1)).toMatchObject({
      title: 'x'.repeat(PULL_REQUEST_TITLE_MAX),
      authorLogin: null,
    });
    expect(snapshotFromGithub({ message: 'Not Found' }, 1)).toBeNull();
    expect(snapshotFromGithub({ title: '\u0000', state: 'open' }, 3)?.title).toBe('#3');
    expect(snapshotFromGithub({ title: 'a', state: 'merged' }, 1)).toBeNull();
  });
});

describe('[core:github-normalize] the text GitHub gives, as the database stores it', () => {
  it('[core:github-normalize] the NUL character, which Postgres refuses in text, is dropped from the title and the login', () => {
    expect(storableText('a\u0000b\u0000')).toBe('ab');
    expect(storableText('Fix the login')).toBe('Fix the login');
    expect(snapshotFromGithub({ title: 'Fix\u0000 the login', state: 'open', user: { login: 'octo\u0000cat' } }, 1)).toMatchObject({
      title: 'Fix the login',
      authorLogin: 'octocat',
    });
  });
});

const NONE = { remaining: null, retryAfter: null, message: null } as const;

describe('[core:github-answers] the answers of GitHub', () => {
  it('[core:github-answers] each status is one outcome; a 403 is the rate limit only when nothing remains or when it is the secondary limit', () => {
    expect(failureKindOf(304, NONE)).toBe('not_modified');
    expect(failureKindOf(401, NONE)).toBe('unauthorized');
    expect(failureKindOf(429, NONE)).toBe('rate_limited');
    expect(failureKindOf(403, { ...NONE, remaining: '0' })).toBe('rate_limited');
    expect(failureKindOf(403, { ...NONE, remaining: '12' })).toBe('no_access');
    expect(failureKindOf(403, { ...NONE, remaining: '12', message: 'Resource not accessible by personal access token' })).toBe('no_access');
    expect(failureKindOf(404, NONE)).toBe('no_access');
    expect(failureKindOf(410, NONE)).toBe('no_access');
    expect(failureKindOf(451, NONE)).toBe('no_access');
    expect(failureKindOf(500, NONE)).toBe('error');
    expect(failureKindOf(422, NONE)).toBe('error');
  });

  it('[core:github-answers] the secondary limit (403 with retry-after, or with its message, and requests left) is the rate limit, never no access', () => {
    expect(failureKindOf(403, { remaining: '4990', retryAfter: '60', message: null })).toBe('rate_limited');
    expect(failureKindOf(403, { remaining: '4990', retryAfter: null, message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' })).toBe('rate_limited');
    expect(failureKindOf(403, { ...NONE, message: 'API rate limit exceeded for user ID 1.' })).toBe('rate_limited');
    expect(errorMessageOf('{"message":"You have exceeded a secondary rate limit.","documentation_url":"https://docs.github.com"}')).toBe('You have exceeded a secondary rate limit.');
    expect(errorMessageOf('{"errors":[]}')).toBeNull();
    expect(errorMessageOf('<html>Forbidden</html>')).toBeNull();
    expect(errorMessageOf('')).toBeNull();
  });

  it('[core:github-answers] keeps an ETag up to the limit and the account of GET /user, never a bot', () => {
    expect(keptEtag('W/"abc"')).toBe('W/"abc"');
    expect(keptEtag(null)).toBeNull();
    expect(keptEtag('')).toBeNull();
    expect(keptEtag('x'.repeat(ETAG_MAX + 1))).toBeNull();
    expect(loginFromGithub({ login: 'octocat', id: 1 })).toBe('octocat');
    expect(loginFromGithub({ login: 'renovate[bot]' })).toBeNull();
    expect(loginFromGithub({ login: '' })).toBeNull();
    expect(loginFromGithub(null)).toBeNull();
  });
});

describe('[core:github-credential-info] the token as the screen sees it', () => {
  const setAt = new Date('2026-12-17T12:00:00Z');

  it('[core:github-credential-info] none is missing; an unreadable one keeps the account and the dates; the rest is the stored state', () => {
    expect(credentialInfoOf(undefined, false)).toEqual({ state: 'missing', login: null, setAt: null, checkedAt: null });
    expect(credentialInfoOf({ state: 'pending', login: null, setAt, checkedAt: null }, true)).toEqual({ state: 'pending', login: null, setAt: '2026-12-17T12:00:00.000Z', checkedAt: null });
    const ok = { state: 'ok', login: 'octocat', setAt, checkedAt: new Date('2026-12-17T12:01:00Z') } as const;
    expect(credentialInfoOf(ok, true)).toEqual({ state: 'ok', login: 'octocat', setAt: '2026-12-17T12:00:00.000Z', checkedAt: '2026-12-17T12:01:00.000Z' });
    expect(credentialInfoOf(ok, false).state).toBe('unreadable');
    expect(credentialInfoOf({ state: 'rejected', login: null, setAt, checkedAt: setAt }, true).state).toBe('rejected');
  });

  it('[core:github-credential-info] a pending token shows no check date, even after the worker tried to open it', () => {
    expect(credentialInfoOf({ state: 'pending', login: null, setAt, checkedAt: new Date('2026-12-17T12:01:00Z') }, true).checkedAt).toBeNull();
    expect(credentialInfoOf({ state: 'pending', login: null, setAt, checkedAt: new Date('2026-12-17T12:01:00Z') }, false)).toMatchObject({ state: 'unreadable', checkedAt: null });
  });
});

describe('[core:github-sync-budget] the round\'s time budget', () => {
  it('[core:github-sync-budget] the round may ask while below the budget, and never once it is reached', () => {
    expect(withinBudget(1000, 1000, 500)).toBe(true);
    expect(withinBudget(1000, 1499, 500)).toBe(true);
    expect(withinBudget(1000, 1500, 500)).toBe(false);
    expect(withinBudget(0, GITHUB_SYNC_BUDGET_MS, GITHUB_SYNC_BUDGET_MS)).toBe(false);
  });
});
