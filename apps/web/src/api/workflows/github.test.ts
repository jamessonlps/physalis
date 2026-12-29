import { TASK_PULL_REQUESTS_MAX, TaskPullRequest } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fetchGithubSettings, fetchTaskPullRequests } from '../endpoints/github';
import { hasPendingPullRequest, toGithubCredentialView, toPullRequestRow } from '../mappers/github';
import {
  githubCredentialFailureOf,
  githubCredentialFailureText,
  pullRequestLinkFailureOf,
  pullRequestLinkRefusalText,
  pullRequestUnlinkedToast,
  pullRequestUnlinkFailureOf,
  pullRequestUnlinkRefusalText,
  PULL_REQUEST_UNLINK_FAILED_TITLE,
} from '../presenters/github';
import { githubKeys, keysAffectedByGithubTokenWrite, keysAffectedByPullRequestWrite } from '../query-keys/github';
import { queryKeys } from '../query-keys/index';
import { linkPullRequestToTask, removeGithubToken, saveGithubToken, unlinkPullRequestFromTask } from './github';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TASK = '00000000-0000-4000-8000-000000000101';
const PR = '00000000-0000-4000-8000-000000000201';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-12-17T12:00:00.000Z';

const PULL_REQUEST = {
  id: PR,
  taskId: TASK,
  owner: 'octo',
  repo: 'app',
  number: 42,
  url: 'https://github.com/octo/app/pull/42',
  title: 'Fix the login',
  state: 'open',
  authorLogin: 'mona',
  mergedAt: null,
  sync: { state: 'ok', checkedAt: AT },
  linkedAt: AT,
};
const PENDING = { ...PULL_REQUEST, title: null, state: null, authorLogin: null, sync: { state: 'pending', checkedAt: null } };

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function routedClient(answer: (method: string, url: string) => Response) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'key',
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      return Promise.resolve(answer(method, url));
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });
const refusal = (path: string, code: string) => apiError(422, 'validation', { issues: [{ path: [path], code }] });

describe('[web-api:github-reads] the GitHub reads', () => {
  it('[web-api:github-reads] reads the settings and the pull requests of a task by ref, and validates them', async () => {
    const settings = { secretsKey: 'configured', credential: { state: 'ok', login: 'mona', setAt: AT, checkedAt: AT } };
    const { api, calls } = routedClient((_method, url) => (url.endsWith('/github') ? json(200, settings) : json(200, { taskId: TASK, items: [PULL_REQUEST] })));
    expect(await fetchGithubSettings(api, WS)).toEqual(settings);
    expect((await fetchTaskPullRequests(api, WS, 'TASK-7')).items).toHaveLength(1);
    expect(calls.map((call) => `${call.method} ${new URL(call.url, 'http://x').pathname}`)).toEqual([
      `GET /api/workspaces/${WS}/github`,
      `GET /api/workspaces/${WS}/tasks/TASK-7/pull-requests`,
    ]);
  });

  it('[web-api:github-reads] the row of a pull request and of the token, and whether a read is still pending', () => {
    expect(toPullRequestRow(TaskPullRequest.parse(PULL_REQUEST))).toEqual({
      id: PR,
      owner: 'octo',
      repo: 'app',
      number: 42,
      url: 'https://github.com/octo/app/pull/42',
      title: 'Fix the login',
      state: 'open',
      authorLogin: 'mona',
      sync: 'ok',
      checkedAt: AT,
    });
    const syncs = (['pending', 'ok', 'no_token', 'token_rejected', 'no_access', 'error'] as const).map(
      (state) => toPullRequestRow(TaskPullRequest.parse({ ...PULL_REQUEST, sync: { state, checkedAt: null } })).sync,
    );
    expect(syncs).toEqual(['pending', 'ok', 'no-token', 'token-rejected', 'no-access', 'error']);
    expect(hasPendingPullRequest([{ sync: { state: 'ok', checkedAt: AT } }])).toBe(false);
    expect(hasPendingPullRequest([{ sync: { state: 'ok', checkedAt: AT } }, { sync: { state: 'pending', checkedAt: null } }])).toBe(true);
    expect(toGithubCredentialView({ state: 'pending', login: null, setAt: AT, checkedAt: null })).toEqual({ state: 'pending', login: null, setAt: AT, checkedAt: null });
  });
});

describe('[web-api:github-link] linking and unlinking a pull request', () => {
  it('[web-api:github-link] a text that is not a pull request is refused without a request; a valid one goes trimmed, under the task id', async () => {
    const { api, calls } = routedClient(() => json(201, PENDING));
    expect(await linkPullRequestToTask(api, WS, TASK, 'https://github.com/octo/app/issues/42')).toBe('invalid');
    expect(calls).toEqual([]);
    expect(await linkPullRequestToTask(api, WS, TASK, '  octo/app#42 ')).toBe('ok');
    expect(calls).toEqual([{ method: 'POST', url: `/api/workspaces/${WS}/tasks/${TASK}/pull-requests`, body: { url: 'octo/app#42' } }]);
  });

  it('[web-api:github-link] the refusals of the API become the result of the screen', async () => {
    const answers = [
      refusal('url', 'already_linked'),
      refusal('url', 'pull_requests_limit'),
      refusal('taskId', 'task_archived'),
      refusal('url', 'invalid_pull_request'),
      apiError(404, 'not_found', { resource: 'task' }),
      apiError(500, 'internal'),
    ];
    const results = [];
    for (const answer of answers) {
      const { api } = routedClient(() => answer);
      results.push(await linkPullRequestToTask(api, WS, TASK, 'octo/app#42'));
    }
    expect(results).toEqual(['already-linked', 'limit', 'task-archived', 'invalid', 'missing', 'failed']);
    expect(pullRequestLinkFailureOf(new Error('network'))).toBe('failed');
  });

  it('[web-api:github-link] unlinks by the ids; a pull request that is gone is already unlinked, not a failure', async () => {
    const { api, calls } = routedClient(() => json(200, { id: PR }));
    expect(await unlinkPullRequestFromTask(api, WS, TASK, PR)).toBe('ok');
    expect(calls).toEqual([{ method: 'DELETE', url: `/api/workspaces/${WS}/tasks/${TASK}/pull-requests/${PR}`, body: undefined }]);
    const gone = routedClient(() => apiError(404, 'not_found', { resource: 'pull_request' }));
    expect(await unlinkPullRequestFromTask(gone.api, WS, TASK, PR)).toBe('already-unlinked');
  });

  it('[web-api:github-link] the other refusals of an unlink: a task that is gone, an archived task and any other failure', async () => {
    const answers = [apiError(404, 'not_found', { resource: 'task' }), apiError(404, 'not_found'), refusal('taskId', 'task_archived'), refusal('url', 'other'), apiError(500, 'internal')];
    const results = [];
    for (const answer of answers) {
      const { api } = routedClient(() => answer);
      results.push(await unlinkPullRequestFromTask(api, WS, TASK, PR));
    }
    expect(results).toEqual(['missing', 'missing', 'task-archived', 'failed', 'failed']);
    expect(pullRequestUnlinkFailureOf(new Error('network'))).toBe('failed');
  });

  it('[web-api:github-link] the texts: each refusal under the field, the toast and the keys a write invalidates', () => {
    expect(pullRequestLinkRefusalText('invalid')).toContain('github.com/owner/repo/pull/123');
    expect(pullRequestLinkRefusalText('already-linked')).toBe('This PR is already linked to this task.');
    expect(pullRequestLinkRefusalText('limit')).toContain(String(TASK_PULL_REQUESTS_MAX));
    expect(pullRequestLinkRefusalText('task-archived')).toBe('The task is archived. Restore it to link PRs.');
    expect(pullRequestLinkRefusalText('missing')).toBe('The task no longer exists.');
    expect(pullRequestLinkRefusalText('failed')).toBe("The PR wasn't linked. Nothing was changed. Try again.");
    expect(pullRequestUnlinkedToast('octo/app#42')).toEqual({ title: 'PR unlinked', description: 'octo/app#42' });
    expect(PULL_REQUEST_UNLINK_FAILED_TITLE).toBe("The PR wasn't unlinked");
    expect(pullRequestUnlinkRefusalText('task-archived')).toBe('The task is archived. Restore it to unlink PRs.');
    expect(pullRequestUnlinkRefusalText('missing')).toBe('The task no longer exists.');
    expect(pullRequestUnlinkRefusalText('failed')).toBe('The PR is still linked. Nothing was changed. Try again.');
    expect(keysAffectedByPullRequestWrite(WS, 'TASK-7')).toEqual([githubKeys.taskPullRequests(WS, 'TASK-7'), queryKeys.activity(WS, 'TASK-7')]);
    expect(keysAffectedByGithubTokenWrite(WS)).toEqual([githubKeys.all(WS)]);
    expect(githubKeys.settings(WS)).toEqual(['workspace', WS, 'github', 'settings']);
    expect(githubKeys.taskPullRequests(WS, 'TASK-7')).toEqual(['workspace', WS, 'github', 'task-pull-requests', 'TASK-7']);
  });
});

describe('[web-api:github-token] saving and removing the token', () => {
  it('[web-api:github-token] saves by PUT and removes by DELETE, without the token anywhere but the body', async () => {
    const { api, calls } = routedClient((method) => json(200, { setAt: method === 'PUT' ? AT : null }));
    expect(await saveGithubToken(api, WS, 'ghp_example')).toBe('ok');
    expect(await removeGithubToken(api, WS)).toBe('ok');
    expect(calls).toEqual([
      { method: 'PUT', url: `/api/workspaces/${WS}/github/credential`, body: { token: 'ghp_example' } },
      { method: 'DELETE', url: `/api/workspaces/${WS}/github/credential`, body: undefined },
    ]);
  });

  it('[web-api:github-token] without the secrets key, with a refused token and on another failure', async () => {
    const noKey = routedClient(() => apiError(503, 'unavailable', { issues: [{ path: [], code: 'secrets_unavailable' }] }));
    expect(await saveGithubToken(noKey.api, WS, 'ghp_example')).toBe('secrets-unavailable');
    const refused = routedClient(() => refusal('token', 'invalid_token'));
    expect(await saveGithubToken(refused.api, WS, 'ghp example')).toBe('invalid');
    const down = routedClient(() => apiError(500, 'internal'));
    expect(await removeGithubToken(down.api, WS)).toBe('failed');
    expect(githubCredentialFailureOf(new ApiError({ kind: 'unavailable', status: 503, traceId: null }))).toBe('failed');
    expect(githubCredentialFailureOf('network')).toBe('failed');
    expect(githubCredentialFailureText('secrets-unavailable', 'save')).toBe('The server has no secrets key. Nothing was changed.');
    expect(githubCredentialFailureText('invalid', 'save')).toBe("That doesn't look like a GitHub token: it has no spaces and at most 1,024 characters. Nothing was changed.");
    expect(githubCredentialFailureText('failed', 'save')).toBe("The token wasn't saved. Nothing was changed. Try again.");
    expect(githubCredentialFailureText('failed', 'remove')).toBe("The token wasn't removed. Nothing was changed. Try again.");
  });
});
