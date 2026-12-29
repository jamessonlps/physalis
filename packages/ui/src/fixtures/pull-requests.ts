import { NOW } from './tasks';
import type { GithubCredentialView, TaskPullRequestRow } from '#lib/domain';

export const pullRequestsNow = NOW;

export const pullRequestRows: TaskPullRequestRow[] = [
  {
    id: 'pr-1',
    owner: 'physalis',
    repo: 'app',
    number: 218,
    url: 'https://github.com/physalis/app/pull/218',
    title: 'GitHub pull requests in tasks',
    state: 'open',
    authorLogin: 'mona',
    sync: 'ok',
    checkedAt: '2026-10-27T17:28:00.000Z',
  },
  {
    id: 'pr-2',
    owner: 'physalis',
    repo: 'app',
    number: 219,
    url: 'https://github.com/physalis/app/pull/219',
    title: 'Pull requests section in the task panel',
    state: 'draft',
    authorLogin: 'mona',
    sync: 'ok',
    checkedAt: '2026-10-27T17:27:00.000Z',
  },
  {
    id: 'pr-3',
    owner: 'acme-org',
    repo: 'billing-service',
    number: 1042,
    url: 'https://github.com/acme-org/billing-service/pull/1042',
    title: 'Fix the rounding of invoices in Brazilian reais',
    state: 'merged',
    authorLogin: 'hubot',
    sync: 'ok',
    checkedAt: '2026-10-27T15:30:00.000Z',
  },
  {
    id: 'pr-4',
    owner: 'acme-org',
    repo: 'billing-service',
    number: 998,
    url: 'https://github.com/acme-org/billing-service/pull/998',
    title: 'Attempt at invoice caching (discarded)',
    state: 'closed',
    authorLogin: 'octocat',
    sync: 'ok',
    checkedAt: '2026-10-27T14:30:00.000Z',
  },
];

export const pullRequestRowsMany: TaskPullRequestRow[] = [
  ...pullRequestRows,
  {
    id: 'pr-10',
    owner: 'acme-org',
    repo: 'billing-service',
    number: 1060,
    url: 'https://github.com/acme-org/billing-service/pull/1060',
    title: 'Migrates the interest calculation to the new billing service and removes the legacy code',
    state: 'open',
    authorLogin: 'mona',
    sync: 'ok',
    checkedAt: '2026-10-27T17:00:00.000Z',
  },
  {
    id: 'pr-11',
    owner: 'physalis',
    repo: 'app',
    number: 230,
    url: 'https://github.com/physalis/app/pull/230',
    title: 'Documents the review flow',
    state: 'merged',
    authorLogin: 'octocat',
    sync: 'ok',
    checkedAt: '2026-10-27T16:00:00.000Z',
  },
];

export const pullRequestRowsWithNotices: TaskPullRequestRow[] = [
  { id: 'pr-5', owner: 'physalis', repo: 'app', number: 220, url: 'https://github.com/physalis/app/pull/220', title: null, state: null, authorLogin: null, sync: 'pending', checkedAt: null },
  { id: 'pr-6', owner: 'physalis', repo: 'app', number: 221, url: 'https://github.com/physalis/app/pull/221', title: null, state: null, authorLogin: null, sync: 'no-token', checkedAt: '2026-10-27T17:29:00.000Z' },
  {
    id: 'pr-7',
    owner: 'physalis',
    repo: 'app',
    number: 222,
    url: 'https://github.com/physalis/app/pull/222',
    title: 'Keyboard shortcuts on the board',
    state: 'open',
    authorLogin: 'mona',
    sync: 'token-rejected',
    checkedAt: '2026-10-27T17:29:00.000Z',
  },
  { id: 'pr-8', owner: 'another-org', repo: 'private', number: 7, url: 'https://github.com/another-org/private/pull/7', title: null, state: null, authorLogin: null, sync: 'no-access', checkedAt: '2026-10-27T17:10:00.000Z' },
  {
    id: 'pr-9',
    owner: 'acme-org',
    repo: 'billing-service',
    number: 1050,
    url: 'https://github.com/acme-org/billing-service/pull/1050',
    title: 'Exports invoices to CSV',
    state: 'merged',
    authorLogin: 'hubot',
    sync: 'error',
    checkedAt: '2026-10-27T17:20:00.000Z',
  },
];

export const githubCredentialOk: GithubCredentialView = { state: 'ok', login: 'mona', setAt: '2026-10-20T09:30:00.000Z', checkedAt: '2026-10-27T17:28:00.000Z' };
export const githubCredentialMissing: GithubCredentialView = { state: 'missing', login: null, setAt: null, checkedAt: null };
export const githubCredentialPending: GithubCredentialView = { state: 'pending', login: null, setAt: '2026-10-27T17:29:50.000Z', checkedAt: null };
export const githubCredentialRejected: GithubCredentialView = { state: 'rejected', login: null, setAt: '2026-10-20T09:30:00.000Z', checkedAt: '2026-10-27T16:30:00.000Z' };
export const githubCredentialUnreadable: GithubCredentialView = { state: 'unreadable', login: null, setAt: '2026-10-20T09:30:00.000Z', checkedAt: null };
