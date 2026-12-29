import { ErrorResponse, GithubCredentialWrite, GithubSettingsOutput, ListTaskActivityOutput, TaskPullRequest, TaskPullRequestsOutput, UnlinkPullRequestResponse } from '@physalis/contracts';
import { createCore, createSecretsKey, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-12-17T12:00:00.000Z'));
const TOKEN = `github_pat_${randomBytes(12).toString('hex')}`;

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let withoutKey: ContractClient;
let aurora: SeededWorkspace;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db, { secretsKey: createSecretsKey(randomBytes(32)) });
  app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  const bare = createContractApp(createCore(testDb.db), clock);
  withoutKey = createClient(bare, await loginOverHttp(bare, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function newTask(title: string) {
  const [list] = aurora.lists;
  if (list === undefined) throw new Error('seed without a list');
  return (await core.createTask({ workspaceId: aurora.id, actorId: aurora.userActorId }, { listId: list.id, title }, randomUUID())).response;
}

describe('[api:github-http] GitHub over HTTP, against the real core', () => {
  it('[api:github-http] the token is saved encrypted and goes pending; the settings never return it; without the secrets key, 503; removing works', async () => {
    expect(GithubSettingsOutput.parse(await (await api.get(`${base()}/github`)).json()).credential.state).toBe('missing');

    const refused = await withoutKey.put(`${base()}/github/credential`, 'github-no-key', { token: TOKEN });
    expect(refused.status).toBe(503);
    expect(ErrorResponse.parse(await refused.json()).error.code).toBe('unavailable');

    const saved = await api.put(`${base()}/github/credential`, 'github-token-1', { token: TOKEN });
    expect(saved.status).toBe(200);
    const body = await saved.text();
    expect(body).not.toContain(TOKEN);
    expect(GithubCredentialWrite.parse(JSON.parse(body)).setAt).not.toBeNull();
    const settings = await (await api.get(`${base()}/github`)).text();
    expect(settings).not.toContain(TOKEN);
    expect(GithubSettingsOutput.parse(JSON.parse(settings))).toMatchObject({ secretsKey: 'configured', credential: { state: 'pending', login: null } });

    const invalid = await api.put(`${base()}/github/credential`, 'github-token-2', { token: 'ghp_with space' });
    expect(invalid.status).toBe(422);
    expect(await invalid.text()).not.toContain('space');

    expect((await api.delete(`${base()}/github/credential`, 'github-token-3')).status).toBe(200);
    expect(GithubSettingsOutput.parse(await (await api.get(`${base()}/github`)).json()).credential.state).toBe('missing');
  });

  it('[api:github-http] links by URL, repeats with the key, lists by id and by ref, refuses the same pull request and unlinks, with the history of the task', async () => {
    const task = await newTask('Review the login');
    const created = await api.post(`${base()}/tasks/${task.id}/pull-requests`, 'github-pr-1', { url: 'https://github.com/Physalis/App/pull/42/files' });
    expect(created.status).toBe(201);
    const pullRequest = TaskPullRequest.parse(await created.json());
    expect(pullRequest).toMatchObject({ owner: 'Physalis', repo: 'App', number: 42, url: 'https://github.com/Physalis/App/pull/42', state: null, sync: { state: 'pending', checkedAt: null } });
    const replay = await api.post(`${base()}/tasks/${task.id}/pull-requests`, 'github-pr-1', { url: 'https://github.com/Physalis/App/pull/42/files' });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');

    const same = await api.post(`${base()}/tasks/${task.id}/pull-requests`, 'github-pr-2', { url: 'physalis/app#42' });
    expect(same.status).toBe(422);
    expect(ErrorResponse.parse(await same.json()).error.details?.issues).toEqual([{ path: ['url'], code: 'already_linked' }]);
    const wrong = await api.post(`${base()}/tasks/${task.id}/pull-requests`, 'github-pr-3', { url: 'https://gitlab.com/a/b/-/merge_requests/1' });
    expect(ErrorResponse.parse(await wrong.json()).error.details?.issues).toEqual([{ path: ['url'], code: 'invalid_pull_request_url' }]);

    const byRef = TaskPullRequestsOutput.parse(await (await api.get(`${base()}/tasks/${task.ref}/pull-requests`)).json());
    expect(byRef).toEqual({ taskId: task.id, items: [pullRequest] });
    const history = ListTaskActivityOutput.parse(await (await api.get(`${base()}/tasks/${task.id}/activity`)).json());
    expect(history.items.find((entry) => entry.operation === 'link_pull_request')?.detail).toEqual({ kind: 'pull_request', pullRequestId: pullRequest.id, owner: 'Physalis', repo: 'App', number: 42 });

    const removed = await api.delete(`${base()}/tasks/${task.id}/pull-requests/${pullRequest.id}`, 'github-pr-4');
    expect(removed.status).toBe(200);
    expect(UnlinkPullRequestResponse.parse(await removed.json())).toEqual({ id: pullRequest.id });
    expect((await api.delete(`${base()}/tasks/${task.id}/pull-requests/${pullRequest.id}`, 'github-pr-5')).status).toBe(404);
    expect((await api.get(`${base()}/tasks/${randomUUID()}/pull-requests`)).status).toBe(404);
  });
});
