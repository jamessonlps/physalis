import { describe, expect, it } from 'vitest';

import type { GithubCredentialView, TaskPullRequestRow } from '#lib/domain';
import {
  githubCredentialRemovable,
  githubCredentialSetLabel,
  githubCredentialStatus,
  githubCredentialTone,
  morePullRequestsLabel,
  PULL_REQUEST_CHIPS_MAX,
  pullRequestChipAlert,
  pullRequestChipLabel,
  pullRequestChipText,
  pullRequestNumberLabel,
  pullRequestLabel,
  pullRequestMeta,
  pullRequestsBody,
  pullRequestSyncNotice,
  pullRequestTitle,
  showPullRequestsProperty,
  splitPullRequestChips,
  unlinkPullRequestLabel,
} from '#lib/pull-requests';

const ROW: TaskPullRequestRow = {
  id: 'pr-1',
  owner: 'octo',
  repo: 'app',
  number: 42,
  url: 'https://github.com/octo/app/pull/42',
  title: 'Fix the login',
  state: 'open',
  authorLogin: 'mona',
  sync: 'ok',
  checkedAt: '2026-12-17T12:00:00.000Z',
};

const CREDENTIAL: GithubCredentialView = { state: 'ok', login: 'mona', setAt: '2026-12-17T12:00:00.000Z', checkedAt: '2026-12-17T12:00:01.000Z' };

describe('[ui:pull-requests] the texts of a pull request', () => {
  it('[ui:pull-requests] the short name, the unlink label and the title, which falls back to the short name before the first read', () => {
    expect(pullRequestLabel(ROW)).toBe('octo/app#42');
    expect(unlinkPullRequestLabel(ROW)).toBe('Unlink octo/app#42');
    expect(pullRequestTitle(ROW)).toBe('Fix the login');
    expect(pullRequestTitle({ ...ROW, title: null })).toBe('octo/app#42');
    expect(pullRequestTitle({ ...ROW, title: '  ' })).toBe('octo/app#42');
  });

  it('[ui:pull-requests] the meta line: the short name, the author and the last read', () => {
    expect(pullRequestMeta(ROW, '2026-12-17T12:05:00.000Z')).toBe('octo/app#42 · by mona · read 5 min ago');
    expect(pullRequestMeta({ ...ROW, authorLogin: null, checkedAt: null }, '2026-12-17T12:05:00.000Z')).toBe('octo/app#42');
  });

  it('[ui:pull-requests] before the first read the title is the short name, so the meta line does not repeat it', () => {
    const unread = { ...ROW, title: null, authorLogin: null };
    expect(pullRequestMeta(unread, '2026-12-17T12:05:00.000Z')).toBe('read 5 min ago');
    expect(pullRequestMeta({ ...unread, checkedAt: null }, '2026-12-17T12:05:00.000Z')).toBe('');
  });

  it('[ui:pull-requests] a read that went well has no notice; the token ones point to the settings', () => {
    expect(pullRequestSyncNotice('ok')).toBeNull();
    expect(pullRequestSyncNotice('pending')).toMatchObject({ tone: 'muted', action: null });
    expect(pullRequestSyncNotice('no-token')).toMatchObject({ tone: 'warning', action: 'Add token' });
    expect(pullRequestSyncNotice('token-rejected')).toMatchObject({ tone: 'error', action: 'Replace token' });
    expect(pullRequestSyncNotice('no-access')).toMatchObject({ tone: 'warning', action: null });
    expect(pullRequestSyncNotice('error')).toMatchObject({ tone: 'muted', action: null });
  });

  it('[ui:pull-requests] the body and when the row appears', () => {
    expect(pullRequestsBody('loading', 0)).toBe('loading');
    expect(pullRequestsBody('error', 2)).toBe('error');
    expect(pullRequestsBody('ready', 0)).toBe('empty');
    expect(pullRequestsBody('ready', 1)).toBe('list');
    expect(showPullRequestsProperty(undefined)).toBe(false);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 0, canLink: false })).toBe(false);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 0, canLink: true })).toBe(true);
    expect(showPullRequestsProperty({ state: 'loading', itemCount: 0, canLink: false })).toBe(true);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 1, canLink: false })).toBe(true);
  });
});

describe('[ui:pull-requests-property] the pull requests as a property of the task', () => {
  const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ ...ROW, id: `pr-${String(index)}`, number: index + 1 }));

  it('[ui:pull-requests-property] the chips shown are the first ones, in order, and the "+N" hides the rest', () => {
    expect(PULL_REQUEST_CHIPS_MAX).toBe(3);
    const six = rows(6);
    const split = splitPullRequestChips(six);
    expect(split.shown.map((row) => row.id)).toEqual(['pr-0', 'pr-1', 'pr-2']);
    expect(split.hidden.map((row) => row.id)).toEqual(['pr-3', 'pr-4', 'pr-5']);
    expect(splitPullRequestChips(rows(3)).hidden).toEqual([]);
    expect(splitPullRequestChips(rows(2)).shown).toHaveLength(2);
    expect(splitPullRequestChips([])).toEqual({ shown: [], hidden: [] });
    expect(splitPullRequestChips(six, 1).hidden).toHaveLength(5);
  });

  it('[ui:pull-requests-property] the accessible name of a chip has the title, the state when read and that it opens GitHub', () => {
    expect(pullRequestChipLabel(ROW)).toBe('Fix the login, open (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: 'draft' })).toBe('Fix the login, draft (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: 'merged' })).toBe('Fix the login, merged (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: 'closed' })).toBe('Fix the login, closed (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: null })).toBe('Fix the login (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: null, title: null })).toBe('octo/app#42 (opens GitHub in another tab)');
  });

  it('[ui:pull-request-chip-text] the text of a chip is the title read, or only owner/repo before the first read (the #number is not repeated)', () => {
    expect(pullRequestChipText(ROW)).toBe('Fix the login');
    expect(pullRequestChipText({ ...ROW, title: null })).toBe('octo/app');
    expect(pullRequestChipText({ ...ROW, title: '' })).toBe('octo/app');
    expect(pullRequestChipText({ ...ROW, title: '   ' })).toBe('octo/app');
    expect(pullRequestChipText({ ...ROW, title: null })).not.toContain('#');
    expect(pullRequestTitle({ ...ROW, title: null })).toBe('octo/app#42');
  });

  it('[ui:pull-request-chip-text] the accessible name of a chip carries the notice of a read that needs the person, with the state and without it', () => {
    expect(pullRequestChipLabel({ ...ROW, sync: 'token-rejected' })).toBe('Fix the login, open. GitHub refused the token. (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: null, sync: 'token-rejected' })).toBe('Fix the login. GitHub refused the token. (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: 'merged', sync: 'no-token' })).toBe(
      'Fix the login, merged. No GitHub token in this workspace. (opens GitHub in another tab)',
    );
    expect(pullRequestChipLabel({ ...ROW, state: null, title: null, sync: 'no-access' })).toBe(
      "octo/app#42. The token doesn't reach this PR, or it doesn't exist. (opens GitHub in another tab)",
    );
  });

  it('[ui:pull-request-chip-text] the accessible name has no notice for a read that is pending, failed on the network or went well', () => {
    expect(pullRequestChipLabel({ ...ROW, sync: 'pending' })).toBe('Fix the login, open (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, state: null, sync: 'pending' })).toBe('Fix the login (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, sync: 'error' })).toBe('Fix the login, open (opens GitHub in another tab)');
    expect(pullRequestChipLabel({ ...ROW, sync: 'ok' })).toBe('Fix the login, open (opens GitHub in another tab)');
  });

  it('[ui:pull-requests-property] the #number of a chip', () => {
    expect(pullRequestNumberLabel(ROW)).toBe('#42');
    expect(pullRequestNumberLabel({ number: 1050 })).toBe('#1050');
  });

  it('[ui:pull-requests-property] only the reads that need the person get the alert mark', () => {
    expect(pullRequestChipAlert('no-token')).toBe('warning');
    expect(pullRequestChipAlert('no-access')).toBe('warning');
    expect(pullRequestChipAlert('token-rejected')).toBe('error');
    expect(pullRequestChipAlert('pending')).toBeNull();
    expect(pullRequestChipAlert('error')).toBeNull();
    expect(pullRequestChipAlert('ok')).toBeNull();
  });

  it('[ui:pull-requests-property] the label of the "+N" is singular for one and plural for the rest', () => {
    expect(morePullRequestsLabel(1)).toBe('1 more pull request');
    expect(morePullRequestsLabel(2)).toBe('2 more pull requests');
    expect(morePullRequestsLabel(12)).toBe('12 more pull requests');
  });

  it('[ui:pull-requests-property] the row appears only with the group and something to show', () => {
    expect(showPullRequestsProperty(undefined)).toBe(false);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 0, canLink: false })).toBe(false);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 0, canLink: true })).toBe(true);
    expect(showPullRequestsProperty({ state: 'ready', itemCount: 2, canLink: false })).toBe(true);
    expect(showPullRequestsProperty({ state: 'loading', itemCount: 0, canLink: false })).toBe(true);
    expect(showPullRequestsProperty({ state: 'error', itemCount: 0, canLink: false })).toBe(true);
  });
});

describe('[ui:github-credential] the workspace token in the settings', () => {
  it('[ui:github-credential] each state has its sentence, its button and its tone', () => {
    expect(githubCredentialStatus(CREDENTIAL).text).toBe('Connected as mona');
    expect(githubCredentialStatus({ ...CREDENTIAL, login: null, setAt: null })).toEqual({ text: 'Connected to GitHub', hint: null });
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'missing' }).text).toBe('No token saved');
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'pending' }).text).toBe('Checking the token on GitHub…');
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'rejected' }).text).toBe('GitHub refused the token');
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'unreadable' }).text).toBe("The token can't be read");
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'unreadable' }).hint).toBe('It was saved with another secrets key. Save it again.');
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'unreadable' }, true).hint).toBe(
      'The server has no secrets key and cannot open the saved token. See the notice above.',
    );
    expect(githubCredentialStatus({ ...CREDENTIAL, state: 'rejected' }, true).hint).toBe('It may have expired or been revoked. Add a new one.');
    expect(githubCredentialSetLabel({ ...CREDENTIAL, state: 'missing' })).toBe('Add token');
    expect(githubCredentialSetLabel(CREDENTIAL)).toBe('Replace token');
    expect(githubCredentialRemovable({ ...CREDENTIAL, state: 'missing' })).toBe(false);
    expect(githubCredentialRemovable({ ...CREDENTIAL, state: 'rejected' })).toBe(true);
    expect(githubCredentialTone(CREDENTIAL)).toBe('ok');
    expect(githubCredentialTone({ ...CREDENTIAL, state: 'pending' })).toBe('muted');
    expect(githubCredentialTone({ ...CREDENTIAL, state: 'unreadable' })).toBe('error');
  });
});
