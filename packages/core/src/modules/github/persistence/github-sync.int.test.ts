import { WorkspaceId, type ChangeNotification } from '@physalis/contracts';
import { githubCredentials, taskPullRequests } from '@physalis/db';
import { archiveTask, closedPortEndpoint, createCoreFixture, createTaskViaCore, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { startFakeGithub, type FakeGithub } from '@physalis/testing/github';
import { asc, eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { createSecretsKey } from '../../../shared/domain/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import { GITHUB_SYNC_BUDGET_MS, type GithubClient } from '../domain/pull-requests.ts';
import { GITHUB_TIMEOUT_MS } from './github-client.ts';
import { createGithubClient } from './github-client.ts';
import { syncGithubWorkspace, workspacesToSyncGithub } from './github-sync.ts';

const TOKEN = `github_pat_${randomBytes(12).toString('hex')}`;
const OTHER_TOKEN = `github_pat_${randomBytes(12).toString('hex')}`;

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let github: FakeGithub;
let client: GithubClient;
let fx: CoreFixture;
let workspaceId: WorkspaceId;
const secretsKey = createSecretsKey(randomBytes(32));
const warnings: string[] = [];
const log: JobLog = { info: () => undefined, warn: (_fields, message) => warnings.push(message), error: () => undefined };

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 }, { secretsKey });
  core = opened.core;
  github = await startFakeGithub({ tokens: { [TOKEN]: 'octocat', [OTHER_TOKEN]: 'hubot' } });
  client = createGithubClient({ apiUrl: `${github.url}/` });
});

afterAll(async () => {
  await github.close();
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the GitHub round');
  workspaceId = WorkspaceId.parse(fx.workspaceId);
  github.setDefect(null);
  github.resetRequests();
  warnings.length = 0;
});

afterEach(() => {
  github.setDefect(null);
});

const key = () => `github-sync-${randomUUID()}`;
const task = (title = 'Task') => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
const link = async (taskId: string, ref: string) => (await core.linkPullRequest(fx.ctx, taskId, { url: ref }, key())).response;
const saveToken = (token = TOKEN) => core.setGithubCredential(fx.ctx, { token }, key());
const round = (now = new Date()) => syncGithubWorkspace(testDb.db, workspaceId, { client, secretsKey, now, log });
const credential = async () => (await core.readGithubSettings(fx.ctx)).credential;
const pullRequestRequests = () => github.requests().filter((request) => request.path.startsWith('/repos/'));

async function rows() {
  return testDb.db
    .select({ number: taskPullRequests.number, state: taskPullRequests.state, title: taskPullRequests.title, sync: taskPullRequests.syncState, etag: taskPullRequests.etag, author: taskPullRequests.authorLogin })
    .from(taskPullRequests)
    .where(eq(taskPullRequests.workspaceId, fx.workspaceId))
    .orderBy(asc(taskPullRequests.number), asc(taskPullRequests.id));
}

async function age(minutes: number): Promise<void> {
  await testDb.pool.query(`UPDATE task_pull_requests SET checked_at = checked_at - make_interval(mins => $2::int) WHERE workspace_id = $1 AND checked_at IS NOT NULL`, [fx.workspaceId, minutes]);
  await testDb.pool.query(`UPDATE github_credentials SET set_at = set_at - make_interval(mins => $2::int + 1) WHERE workspace_id = $1`, [fx.workspaceId, minutes]);
}

async function noticesDuring(run: () => Promise<unknown>, expected: number): Promise<string[]> {
  const received: ChangeNotification[] = [];
  const unsubscribe = await core.changes.subscribe((signal) => {
    if (signal.type === 'change' && signal.change.kind === 'github' && signal.change.ws === fx.workspaceId) received.push(signal.change);
  });
  try {
    await run();
    if (expected > 0) await waitFor(() => received.length >= expected, { timeoutMs: 15_000, description: 'the github notices' });
    else await new Promise((resolve) => setTimeout(resolve, 300));
    return received.map((change) => change.id).sort();
  } finally {
    unsubscribe();
  }
}

function publish(number: number, input: { title?: string; state?: 'open' | 'closed'; draft?: boolean; mergedAt?: string | null; owner?: string; repo?: string } = {}) {
  github.setPullRequest({ owner: input.owner ?? 'Physalis', repo: input.repo ?? 'App', number, title: input.title ?? `PR ${String(number)}`, state: input.state ?? 'open', draft: input.draft ?? false, mergedAt: input.mergedAt ?? null, author: 'octocat' });
}

describe('[core:github-sync-token] the check of the token', () => {
  it('[core:github-sync-token] a pending token becomes ok with the account and the workspace is notified; a token GitHub refuses becomes rejected', async () => {
    await saveToken();
    const notices = await noticesDuring(() => round(), 1);
    expect(notices).toEqual([fx.workspaceId]);
    expect(await credential()).toMatchObject({ state: 'ok', login: 'octocat' });
    expect(github.requests().map((request) => request.path)).toEqual(['/user']);

    await saveToken(`github_pat_${randomBytes(8).toString('hex')}`);
    expect(await round()).toEqual({ requested: 0, changedTasks: 0, stopped: 'none' });
    expect(await credential()).toMatchObject({ state: 'rejected', login: null });
  });

  it('[core:github-sync-token] GitHub out leaves the token pending for the next round; an answer outside the format too', async () => {
    await saveToken();
    github.setDefect('down');
    expect(await round()).toEqual({ requested: 0, changedTasks: 0, stopped: 'token_unchecked' });
    github.setDefect('malformed');
    expect((await round()).stopped).toBe('token_unchecked');
    expect((await credential()).state).toBe('pending');
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
  });

  it('[core:github-sync-token] a token saved while it was being checked wins: the verdict of the old one is not written', async () => {
    await saveToken();
    const racing: GithubClient = {
      viewer: async (token) => {
        await core.setGithubCredential(fx.ctx, { token: OTHER_TOKEN }, key());
        return client.viewer(token);
      },
      pullRequest: (token, ref, etag) => client.pullRequest(token, ref, etag),
    };
    await syncGithubWorkspace(testDb.db, workspaceId, { client: racing, secretsKey, now: new Date() });
    expect(await credential()).toMatchObject({ state: 'pending', login: null });
    await round();
    expect(await credential()).toMatchObject({ state: 'ok', login: 'hubot' });
  });
});

describe('[core:github-sync-states] the pull requests read from GitHub', () => {
  it('[core:github-sync-states] reads open, draft, merged and closed, a missing one is no_access, and the same pull request in two tasks is asked once', async () => {
    const first = await task('First');
    const second = await task('Second');
    publish(1, { title: 'Open' });
    publish(2, { draft: true });
    publish(3, { state: 'closed', mergedAt: '2026-12-10T12:00:00Z' });
    publish(4, { state: 'closed' });
    for (const number of [1, 2, 3, 4, 5]) await link(first.id, `Physalis/App#${String(number)}`);
    await link(second.id, 'physalis/app#1');
    await saveToken();

    const notices = await noticesDuring(async () => {
      expect(await round()).toEqual({ requested: 5, changedTasks: 2, stopped: 'none' });
    }, 3);
    expect(notices).toEqual([first.id, second.id, fx.workspaceId].sort());
    expect((await rows()).map((row) => [row.number, row.state, row.sync])).toEqual([
      [1, 'open', 'ok'],
      [1, 'open', 'ok'],
      [2, 'draft', 'ok'],
      [3, 'merged', 'ok'],
      [4, 'closed', 'ok'],
      [5, null, 'no_access'],
    ]);
    const listed = await core.listTaskPullRequests(fx.ctx, first.id);
    expect(listed.items[0]).toMatchObject({ title: 'Open', state: 'open', authorLogin: 'octocat', sync: { state: 'ok' } });
    expect(listed.items[2]?.mergedAt).toBe('2026-12-10T12:00:00.000Z');
    expect(pullRequestRequests()).toHaveLength(5);
  });

  it('[core:github-sync-due] a task that links a pull request another task already read makes the next read of both a full one', async () => {
    const first = await task('First');
    const second = await task('Second');
    publish(1);
    await link(first.id, 'Physalis/App#1');
    await saveToken();
    await round();
    await link(second.id, 'Physalis/App#1');
    await age(6);
    github.resetRequests();
    expect(await round()).toMatchObject({ requested: 1, changedTasks: 1 });
    expect(pullRequestRequests()).toEqual([{ path: '/repos/Physalis/App/pulls/1', status: 200, conditional: false }]);
    expect((await rows()).map((row) => row.sync)).toEqual(['ok', 'ok']);
  });

  it('[core:github-sync-due] nothing is due right after a round; after 5 minutes the open ones are read with the ETag (304, nothing notified); the closed after an hour; the merged never', async () => {
    const created = await task();
    publish(1);
    publish(3, { state: 'closed', mergedAt: '2026-12-10T12:00:00Z' });
    publish(4, { state: 'closed' });
    for (const number of [1, 3, 4]) await link(created.id, `Physalis/App#${String(number)}`);
    await saveToken();
    await round();
    github.resetRequests();

    expect(await round()).toEqual({ requested: 0, changedTasks: 0, stopped: 'none' });
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);

    await age(6);
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
    expect(await noticesDuring(async () => {
      expect(await round()).toMatchObject({ requested: 1, changedTasks: 0 });
    }, 0)).toEqual([]);
    expect(pullRequestRequests()).toEqual([{ path: '/repos/Physalis/App/pulls/1', status: 304, conditional: true }]);

    github.resetRequests();
    await age(61);
    publish(1, { title: 'Brand new title' });
    expect(await round()).toMatchObject({ requested: 2, changedTasks: 1 });
    expect(pullRequestRequests().map((request) => `${request.path} ${String(request.status)}`).sort()).toEqual(['/repos/Physalis/App/pulls/1 200', '/repos/Physalis/App/pulls/4 304']);
    expect((await rows())[0]).toMatchObject({ title: 'Brand new title', sync: 'ok' });

    await testDb.pool.query(`UPDATE task_pull_requests SET etag = NULL WHERE workspace_id = $1`, [fx.workspaceId]);
    github.resetRequests();
    await age(6);
    expect(await round()).toMatchObject({ requested: 1, changedTasks: 0 });
    expect(pullRequestRequests()).toEqual([{ path: '/repos/Physalis/App/pulls/1', status: 200, conditional: false }]);
  });

  it('[core:github-sync-due] a failed read is retried after 30 minutes; GitHub out on a pull request is error; an answer outside the format too; the archived task waits', async () => {
    const created = await task();
    const archived = await task('Archived one');
    publish(1);
    await link(created.id, 'Physalis/App#1');
    await link(archived.id, 'Physalis/App#2');
    await archiveTask(testDb.db, archived.id);
    await saveToken();
    await round();
    github.setDefect('down');
    await age(6);
    expect(await round()).toMatchObject({ requested: 1 });
    expect((await rows()).map((row) => [row.number, row.sync])).toEqual([
      [1, 'error'],
      [2, 'pending'],
    ]);
    github.setDefect('malformed');
    await age(29);
    expect(await round()).toMatchObject({ requested: 0 });
    await age(2);
    expect(await round()).toMatchObject({ requested: 1 });
    expect((await rows())[0]?.sync).toBe('error');
    github.setDefect(null);
    await age(31);
    await round();
    expect((await rows())[0]).toMatchObject({ sync: 'ok', state: 'open' });
  });
});

describe('[core:github-sync-refusals] without a usable token and when GitHub stops the round', () => {
  it('[core:github-sync-refusals] without a token the pull requests are no_token; with another secrets key too; a refused token makes them token_rejected', async () => {
    const created = await task();
    publish(1);
    await link(created.id, 'Physalis/App#1');
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
    expect(await noticesDuring(async () => {
      expect(await round()).toEqual({ requested: 0, changedTasks: 1, stopped: 'none' });
    }, 1)).toEqual([created.id]);
    expect((await rows())[0]?.sync).toBe('no_token');
    expect(await round()).toEqual({ requested: 0, changedTasks: 0, stopped: 'none' });
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);

    await saveToken();
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
    const otherKey = createSecretsKey(randomBytes(32));
    expect(await syncGithubWorkspace(testDb.db, workspaceId, { client, secretsKey: otherKey, now: new Date() })).toEqual({ requested: 0, changedTasks: 0, stopped: 'none' });
    expect((await rows())[0]?.sync).toBe('no_token');
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);
    expect(await workspacesToSyncGithub(testDb.db, new Date(Date.now() + 29 * 60_000))).not.toContain(fx.workspaceId);
    expect(await workspacesToSyncGithub(testDb.db, new Date(Date.now() + 31 * 60_000))).toContain(fx.workspaceId);
    expect((await credential()).checkedAt).toBeNull();
    expect(await syncGithubWorkspace(testDb.db, workspaceId, { client, secretsKey: undefined, now: new Date(Date.now() + 31 * 60_000) })).toMatchObject({ requested: 0, changedTasks: 0 });
    expect(await workspacesToSyncGithub(testDb.db, new Date(Date.now() + 32 * 60_000))).not.toContain(fx.workspaceId);
    expect((await rows())[0]?.sync).toBe('no_token');
    await age(62);
    expect(await round()).toMatchObject({ requested: 1, changedTasks: 1, stopped: 'none' });
    expect(await credential()).toMatchObject({ state: 'ok', login: 'octocat' });
    expect((await rows())[0]?.sync).toBe('ok');
    github.resetRequests();

    await testDb.db.update(githubCredentials).set({ state: 'rejected' }).where(eq(githubCredentials.workspaceId, fx.workspaceId));
    await age(6);
    await link(created.id, 'Physalis/App#2');
    expect(await round()).toEqual({ requested: 0, changedTasks: 1, stopped: 'none' });
    expect((await rows()).map((row) => row.sync)).toEqual(['token_rejected', 'token_rejected']);
    expect(github.requests()).toEqual([]);
  });

  it('[core:github-sync-refusals] a 401 on a pull request refuses the token and marks the rest; a new token reads everything again', async () => {
    const created = await task();
    publish(1);
    publish(2);
    await link(created.id, 'Physalis/App#1');
    await link(created.id, 'Physalis/App#2');
    await saveToken(OTHER_TOKEN);
    await round();
    github.setToken(OTHER_TOKEN, null);
    await age(6);
    expect(await round()).toEqual({ requested: 1, changedTasks: 1, stopped: 'token_rejected' });
    expect((await credential()).state).toBe('rejected');
    expect((await rows()).map((row) => [row.sync, row.state])).toEqual([
      ['token_rejected', 'open'],
      ['token_rejected', 'open'],
    ]);
    github.setToken(OTHER_TOKEN, 'hubot');

    await saveToken();
    expect(await round()).toMatchObject({ requested: 2, stopped: 'none' });
    expect((await rows()).map((row) => row.sync)).toEqual(['ok', 'ok']);
  });

  it('[core:github-sync-refusals] removing the token marks the pull requests not merged as no_token in the next round, at once; the merged one stays as it was', async () => {
    const created = await task();
    publish(1);
    publish(3, { state: 'closed', mergedAt: '2026-12-10T12:00:00Z' });
    await link(created.id, 'Physalis/App#1');
    await link(created.id, 'Physalis/App#3');
    await saveToken();
    await round();
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);

    await core.removeGithubCredential(fx.ctx, key());
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
    github.resetRequests();
    expect(await noticesDuring(async () => {
      expect(await round()).toEqual({ requested: 0, changedTasks: 1, stopped: 'none' });
    }, 1)).toEqual([created.id]);
    expect((await rows()).map((row) => [row.number, row.state, row.sync])).toEqual([
      [1, 'open', 'no_token'],
      [3, 'merged', 'ok'],
    ]);
    expect(github.requests()).toEqual([]);
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);
  });

  it('[core:github-sync-refusals] a title with the NUL character is written without it, and the round does not repeat', async () => {
    const created = await task();
    github.setPullRequest({ owner: 'Physalis', repo: 'App', number: 1, title: 'Fix\u0000 the login', state: 'open', author: 'octocat' });
    await link(created.id, 'Physalis/App#1');
    await saveToken();
    expect(await round()).toMatchObject({ requested: 1, changedTasks: 1, stopped: 'none' });
    expect((await rows())[0]).toMatchObject({ title: 'Fix the login', sync: 'ok' });
    expect(await workspacesToSyncGithub(testDb.db, new Date())).not.toContain(fx.workspaceId);
  });

  it('[core:github-sync-refusals] GitHub\'s secondary rate limit (403 with retry-after and requests left) stops the round as the rate limit, never as no access', async () => {
    const created = await task();
    publish(1);
    publish(2);
    await link(created.id, 'Physalis/App#1');
    await link(created.id, 'Physalis/App#2');
    await saveToken();
    await round();
    github.setDefect('secondary_rate_limited');
    await age(6);
    expect(await round()).toEqual({ requested: 1, changedTasks: 0, stopped: 'rate_limited' });
    expect(warnings).toEqual(['github rate limit reached']);
    expect((await rows()).map((row) => row.sync)).toEqual(['ok', 'ok']);
  });

  it('[core:github-sync-budget] past the time budget the round asks nothing more and writes what it read; the rest is due in the next round', async () => {
    const created = await task();
    for (const number of [1, 2, 3]) {
      publish(number);
      await link(created.id, `Physalis/App#${String(number)}`);
    }
    await saveToken();
    let at = 0;
    const clock = () => (at += 100);
    const summary = await syncGithubWorkspace(testDb.db, workspaceId, { client, secretsKey, now: new Date(), log, clock, budgetMs: 250 });
    expect(summary).toEqual({ requested: 2, changedTasks: 1, stopped: 'time_budget' });
    expect(warnings).toEqual(['github round time budget reached']);
    expect((await rows()).map((row) => [row.number, row.sync])).toEqual([
      [1, 'ok'],
      [2, 'ok'],
      [3, 'pending'],
    ]);
    expect(await workspacesToSyncGithub(testDb.db, new Date())).toContain(fx.workspaceId);
    expect(await round()).toMatchObject({ requested: 1, stopped: 'none' });
    expect((await rows()).map((row) => row.sync)).toEqual(['ok', 'ok', 'ok']);
  });

  it('[core:github-sync-budget] the budget, the token check and the last request fit in the deadline of the installed github-sync job', async () => {
    const installed = await testDb.pool.query<{ expire_seconds: number }>(`SELECT expire_seconds FROM pgboss.queue WHERE name = 'github-sync'`);
    const deadlineMs = Number(installed.rows[0]?.expire_seconds) * 1000;
    expect(GITHUB_SYNC_BUDGET_MS + 2 * GITHUB_TIMEOUT_MS).toBeLessThan(deadlineMs - 60_000);
  });

  it('[core:github-sync-refusals] the rate limit stops the round without writing and leaves a warning without data', async () => {
    const created = await task();
    publish(1);
    await link(created.id, 'Physalis/App#1');
    await saveToken();
    await round();
    github.setDefect('rate_limited');
    await age(6);
    expect(await round()).toEqual({ requested: 1, changedTasks: 0, stopped: 'rate_limited' });
    expect(warnings).toEqual(['github rate limit reached']);
    expect(await syncGithubWorkspace(testDb.db, workspaceId, { client, secretsKey, now: new Date() })).toMatchObject({ stopped: 'rate_limited' });
    expect((await rows())[0]?.sync).toBe('ok');
  });

  it('[core:github-client] GitHub unreachable is error, never an exception', async () => {
    const unreachable = createGithubClient({ apiUrl: await closedPortEndpoint(), timeoutMs: 2000 });
    expect(await unreachable.viewer(TOKEN)).toEqual({ kind: 'error' });
    expect(await unreachable.pullRequest(TOKEN, { owner: 'a', repo: 'b', number: 1 }, null)).toEqual({ kind: 'error' });
  });
});
