import { ErrorResponse, forbidden, GithubCredentialWrite, GithubSettingsOutput, notFound, TaskPullRequest, TaskPullRequestsOutput, UnlinkPullRequestResponse, validation } from '@physalis/contracts';
import { DomainFailure, SecretsUnavailableError, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, TASK, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const BASE = `/workspaces/${WORKSPACE_ID}`;
const PR_ID = '019a0000-0000-7000-8000-000000007101';
const KEY = { 'Idempotency-Key': 'github-1' };
const TOKEN = 'github_pat_test0000000000000000';

const SETTINGS = GithubSettingsOutput.parse({ secretsKey: 'configured', credential: { state: 'ok', login: 'octocat', setAt: '2026-12-17T12:00:00.000Z', checkedAt: '2026-12-17T12:00:05.000Z' } });
const WRITE = GithubCredentialWrite.parse({ setAt: '2026-12-17T12:00:00.000Z' });
const PULL_REQUEST = TaskPullRequest.parse({
  id: PR_ID,
  taskId: TASK.id,
  owner: 'Physalis',
  repo: 'App',
  number: 42,
  url: 'https://github.com/Physalis/App/pull/42',
  title: 'Fix the login',
  state: 'open',
  authorLogin: 'octocat',
  mergedAt: null,
  sync: { state: 'ok', checkedAt: '2026-12-17T12:01:00.000Z' },
  linkedAt: '2026-12-17T12:00:00.000Z',
});
const PULL_REQUESTS = TaskPullRequestsOutput.parse({ taskId: TASK.id, items: [PULL_REQUEST] });
const UNLINKED = UnlinkPullRequestResponse.parse({ id: PR_ID });

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = { ...BEARER, ...KEY }): [string, RequestInit] {
  return [
    url,
    { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
  ];
}

function create(overrides: Partial<ApiCore> = {}) {
  const readGithubSettings = vi.fn<ApiCore['readGithubSettings']>(() => Promise.resolve(SETTINGS));
  const setGithubCredential = vi.fn<ApiCore['setGithubCredential']>(() => Promise.resolve({ response: WRITE, replayed: false }));
  const removeGithubCredential = vi.fn<ApiCore['removeGithubCredential']>(() => Promise.resolve({ response: { setAt: null }, replayed: false }));
  const listTaskPullRequests = vi.fn<ApiCore['listTaskPullRequests']>(() => Promise.resolve(PULL_REQUESTS));
  const linkPullRequest = vi.fn<ApiCore['linkPullRequest']>(() => Promise.resolve({ response: PULL_REQUEST, replayed: false }));
  const unlinkPullRequest = vi.fn<ApiCore['unlinkPullRequest']>(() => Promise.resolve({ response: UNLINKED, replayed: false }));
  const core = { readGithubSettings, setGithubCredential, removeGithubCredential, listTaskPullRequests, linkPullRequest, unlinkPullRequest, ...overrides };
  return { ...createTestApp({ core }), readGithubSettings, setGithubCredential, removeGithubCredential, listTaskPullRequests, linkPullRequest, unlinkPullRequest };
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });
const PRS_URL = (task: string = TASK.id) => `${BASE}/tasks/${task}/pull-requests`;

describe('[api:github-settings-routes] the GitHub settings of the workspace', () => {
  it('[api:github-settings-routes] GET returns the settings; PUT passes the body and the key and never echoes the token; DELETE removes', async () => {
    const { app, readGithubSettings, setGithubCredential, removeGithubCredential } = create();

    const read = await app.request(...send('GET', `${BASE}/github`, undefined, BEARER));
    expect(read.status).toBe(200);
    expect(GithubSettingsOutput.parse(await read.json())).toEqual(SETTINGS);
    expect(readGithubSettings).toHaveBeenCalledWith(ctxOf(read));

    const saved = await app.request(...send('PUT', `${BASE}/github/credential`, { token: TOKEN }));
    expect(saved.status).toBe(200);
    const body = await saved.text();
    expect(GithubCredentialWrite.parse(JSON.parse(body))).toEqual(WRITE);
    expect(body).not.toContain(TOKEN);
    expect(saved.headers.get('Idempotency-Replayed')).toBeNull();
    expect(setGithubCredential).toHaveBeenCalledWith(ctxOf(saved), { token: TOKEN }, 'github-1');

    const removed = await app.request(...send('DELETE', `${BASE}/github/credential`));
    expect(removed.status).toBe(200);
    expect(GithubCredentialWrite.parse(await removed.json())).toEqual({ setAt: null });
    expect(removeGithubCredential).toHaveBeenCalledWith(ctxOf(removed), 'github-1');
  });

  it('[api:github-settings-routes] the replays carry Idempotency-Replayed; without the key the write is refused before the core', async () => {
    const replay = create({
      setGithubCredential: () => Promise.resolve({ response: WRITE, replayed: true }),
      removeGithubCredential: () => Promise.resolve({ response: { setAt: null }, replayed: true }),
    });
    expect((await replay.app.request(...send('PUT', `${BASE}/github/credential`, { token: TOKEN }))).headers.get('Idempotency-Replayed')).toBe('true');
    expect((await replay.app.request(...send('DELETE', `${BASE}/github/credential`))).headers.get('Idempotency-Replayed')).toBe('true');

    const { app, setGithubCredential } = create();
    expect((await app.request(...send('PUT', `${BASE}/github/credential`, { token: TOKEN }, BEARER))).status).toBe(422);
    expect(setGithubCredential).not.toHaveBeenCalled();
  });

  it('[api:github-settings-routes] without the secrets key it is 503 secrets_unavailable; the agent gets 403', async () => {
    const without = create({ setGithubCredential: () => Promise.reject(new SecretsUnavailableError()) });
    const refused = await without.app.request(...send('PUT', `${BASE}/github/credential`, { token: TOKEN }));
    expect(refused.status).toBe(503);
    const { error } = ErrorResponse.parse(await refused.json());
    expect(error.details?.issues?.[0]?.code).toBe('secrets_unavailable');
    expect(JSON.stringify(error)).not.toContain(TOKEN);

    const agent = create({ setGithubCredential: () => Promise.reject(new DomainFailure(forbidden())) });
    expect((await agent.app.request(...send('PUT', `${BASE}/github/credential`, { token: TOKEN }))).status).toBe(403);
  });
});

describe('[api:github-pull-request-routes] the pull requests of a task', () => {
  it('[api:github-pull-request-routes] GET accepts the id and the ref and returns the pull requests', async () => {
    const { app, listTaskPullRequests } = create();
    const byId = await app.request(...send('GET', PRS_URL(), undefined, BEARER));
    const byRef = await app.request(...send('GET', PRS_URL('TASK-1'), undefined, BEARER));
    expect(byId.status).toBe(200);
    expect(TaskPullRequestsOutput.parse(await byId.json())).toEqual(PULL_REQUESTS);
    expect(byRef.status).toBe(200);
    expect(listTaskPullRequests.mock.calls).toEqual([
      [ctxOf(byId), TASK.id],
      [ctxOf(byRef), 'TASK-1'],
    ]);
  });

  it('[api:github-pull-request-routes] POST answers 201 and the replay 200 with Idempotency-Replayed; the ref of the task is refused on writes', async () => {
    const { app, linkPullRequest } = create();
    const first = await app.request(...send('POST', PRS_URL(), { url: 'https://github.com/Physalis/App/pull/42' }));
    expect(first.status).toBe(201);
    expect(TaskPullRequest.parse(await first.json())).toEqual(PULL_REQUEST);
    expect(linkPullRequest).toHaveBeenCalledWith(ctxOf(first), TASK.id, { url: 'https://github.com/Physalis/App/pull/42' }, 'github-1');

    const replay = create({ linkPullRequest: () => Promise.resolve({ response: PULL_REQUEST, replayed: true }) });
    const again = await replay.app.request(...send('POST', PRS_URL(), { url: 'Physalis/App#42' }));
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');

    expect((await app.request(...send('POST', PRS_URL('TASK-1'), { url: 'a/b#1' }))).status).toBe(422);
    expect(linkPullRequest).toHaveBeenCalledTimes(1);
  });

  it('[api:github-pull-request-routes] the refusals of the core keep their status: 422 on the body, 404 of a task', async () => {
    const limited = create({ linkPullRequest: () => Promise.reject(new DomainFailure(validation([{ path: ['url'], code: 'pull_requests_limit' }]))) });
    const refused = await limited.app.request(...send('POST', PRS_URL(), { url: 'a/b#1' }));
    expect(refused.status).toBe(422);
    expect(ErrorResponse.parse(await refused.json()).error.details?.issues).toEqual([{ path: ['url'], code: 'pull_requests_limit' }]);

    const missing = create({ listTaskPullRequests: () => Promise.reject(new DomainFailure(notFound('task'))) });
    expect((await missing.app.request(...send('GET', PRS_URL(), undefined, BEARER))).status).toBe(404);
  });

  it('[api:github-pull-request-routes] DELETE passes the task, the pull request and the key; the replay carries Idempotency-Replayed', async () => {
    const { app, unlinkPullRequest } = create();
    const removed = await app.request(...send('DELETE', `${PRS_URL()}/${PR_ID}`));
    expect(removed.status).toBe(200);
    expect(UnlinkPullRequestResponse.parse(await removed.json())).toEqual(UNLINKED);
    expect(unlinkPullRequest).toHaveBeenCalledWith(ctxOf(removed), TASK.id, PR_ID, 'github-1');

    const replay = create({ unlinkPullRequest: () => Promise.resolve({ response: UNLINKED, replayed: true }) });
    expect((await replay.app.request(...send('DELETE', `${PRS_URL()}/${PR_ID}`))).headers.get('Idempotency-Replayed')).toBe('true');
    expect((await app.request(...send('DELETE', `${PRS_URL()}/not-a-uuid`))).status).toBe(422);
  });
});
