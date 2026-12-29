import { TASK_PULL_REQUESTS_MAX } from '@physalis/contracts';
import { activity, githubCredentials, taskPullRequests } from '@physalis/db';
import { archiveTask, createCoreFixture, createTaskViaCore, domainErrorOf, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore, openCore, type OpenedCore } from '../../../create-core.ts';
import { createSecretsKey, DomainFailure, SecretsUnavailableError } from '../../../shared/domain/index.ts';
import { purgeExpiredTrash } from '../../tasks/persistence/trash-purge.ts';

let testDb: TestDb;
let opened: OpenedCore;
let core: ApiCore;
let fx: CoreFixture;
const secretsKey = createSecretsKey(randomBytes(32));

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  opened = openCore(testDb.connectionString, { max: 20 }, { secretsKey });
  core = opened.core;
});

afterAll(async () => {
  await opened.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the GitHub');
});

const key = () => `github-${randomUUID()}`;
const newToken = () => `github_pat_${randomBytes(18).toString('hex')}`;
const task = (title = 'Task with PR') => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title });
const link = (taskId: string, url: string, idempotencyKey = key()) => core.linkPullRequest(fx.ctx, taskId, { url }, idempotencyKey);
const invalid = (path: string, code: string) => ({ kind: 'validation', issues: [{ path: [path], code }] });

async function queuedRounds(): Promise<number> {
  const result = await testDb.pool.query<{ total: string }>(`SELECT count(*) AS total FROM pgboss.job WHERE name = 'github-sync' AND data->>'workspaceId' = $1`, [fx.workspaceId]);
  return Number(result.rows[0]?.total ?? 0);
}

async function clearQueuedRounds(): Promise<void> {
  await testDb.pool.query(`DELETE FROM pgboss.job WHERE name = 'github-sync' AND data->>'workspaceId' = $1`, [fx.workspaceId]);
}

async function operations(...names: string[]) {
  return testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, actorId: activity.actorId, before: activity.before, after: activity.after, revision: activity.revision })
    .from(activity)
    .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.operation, names)))
    .orderBy(activity.id);
}

describe('[core:github-credential] the workspace token', () => {
  it('[core:github-credential] saving encrypts the token, goes back to pending and enqueues the check; the activity and the stored row never carry it', async () => {
    const token = newToken();
    expect(await core.readGithubSettings(fx.ctx)).toEqual({ secretsKey: 'configured', credential: { state: 'missing', login: null, setAt: null, checkedAt: null } });

    const saved = await core.setGithubCredential(fx.ctx, { token }, key());
    expect(saved.replayed).toBe(false);
    const settings = await core.readGithubSettings(fx.ctx);
    expect(settings.credential).toEqual({ state: 'pending', login: null, setAt: saved.response.setAt, checkedAt: null });
    expect(await queuedRounds()).toBe(1);

    const [row] = await testDb.db.select().from(githubCredentials).where(eq(githubCredentials.workspaceId, fx.workspaceId));
    expect(row?.ciphertext.includes(Buffer.from(token))).toBe(false);
    const written = await operations('set_github_credential');
    expect(written).toEqual([{ operation: 'set_github_credential', itemId: null, actorId: fx.actorId, before: { source: null }, after: { source: 'workspace' }, revision: null }]);
    const stored = await testDb.pool.query<{ total: string }>(`SELECT count(*) AS total FROM idempotency_keys WHERE workspace_id = $1 AND (request_hash LIKE $2 OR response::text LIKE $2)`, [fx.workspaceId, `%${token}%`]);
    expect(Number(stored.rows[0]?.total)).toBe(0);
  });

  it('[core:github-credential] the same key replays; the same key with another token is an idempotency conflict; a new token replaces the checked one', async () => {
    const first = newToken();
    const idempotencyKey = key();
    const saved = await core.setGithubCredential(fx.ctx, { token: first }, idempotencyKey);
    expect((await core.setGithubCredential(fx.ctx, { token: first }, idempotencyKey)).replayed).toBe(true);
    expect(await domainErrorOf(core.setGithubCredential(fx.ctx, { token: newToken() }, idempotencyKey))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    await testDb.db.update(githubCredentials).set({ state: 'ok', login: 'octocat', checkedAt: sql`now()` }).where(eq(githubCredentials.workspaceId, fx.workspaceId));
    const replaced = await core.setGithubCredential(fx.ctx, { token: newToken() }, key());
    expect(Date.parse(replaced.response.setAt ?? '')).toBeGreaterThanOrEqual(Date.parse(saved.response.setAt ?? ''));
    expect((await core.readGithubSettings(fx.ctx)).credential).toMatchObject({ state: 'pending', login: null, checkedAt: null });
    expect((await operations('set_github_credential')).map((entry) => entry.before)).toEqual([{ source: null }, { source: 'workspace' }]);
  });

  it('[core:github-credential] the token date comes from the application clock (the one of the worker\'s reads), never from the database', async () => {
    const appInstant = new Date('2031-03-04T05:06:07.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: appInstant });
    try {
      const saved = await core.setGithubCredential(fx.ctx, { token: newToken() }, key());
      expect(saved.response.setAt).toBe(appInstant.toISOString());
    } finally {
      vi.useRealTimers();
    }
    const [row] = await testDb.db.select({ setAt: githubCredentials.setAt }).from(githubCredentials).where(eq(githubCredentials.workspaceId, fx.workspaceId));
    expect(row?.setAt.toISOString()).toBe(appInstant.toISOString());
  });

  it('[core:github-credential] removing deletes it with the activity and enqueues the round; removing again writes nothing; another secrets key reads it as unreadable', async () => {
    await core.setGithubCredential(fx.ctx, { token: newToken() }, key());
    const other = createCore(testDb.db, { secretsKey: createSecretsKey(randomBytes(32)) });
    expect((await other.readGithubSettings(fx.ctx)).credential.state).toBe('unreadable');
    expect((await createCore(testDb.db).readGithubSettings(fx.ctx))).toMatchObject({ secretsKey: 'missing', credential: { state: 'unreadable' } });

    await clearQueuedRounds();
    expect((await core.removeGithubCredential(fx.ctx, key())).response).toEqual({ setAt: null });
    expect((await core.readGithubSettings(fx.ctx)).credential.state).toBe('missing');
    expect(await queuedRounds()).toBe(1);
    await clearQueuedRounds();
    await core.removeGithubCredential(fx.ctx, key());
    expect(await queuedRounds()).toBe(0);
    expect((await operations('remove_github_credential')).map((entry) => [entry.before, entry.after])).toEqual([[{ source: 'workspace' }, { source: null }]]);
  });

  it('[core:github-credential-refused] without the secrets key it is 503 after the validation; the agent is forbidden; a token with spaces is invalid without the value', async () => {
    const withoutKey = createCore(testDb.db);
    await expect(withoutKey.setGithubCredential(fx.ctx, { token: newToken() }, key())).rejects.toBeInstanceOf(SecretsUnavailableError);
    expect(await domainErrorOf(withoutKey.setGithubCredential(fx.ctx, { token: '' }, key()))).toEqual(invalid('token', 'too_small'));

    const agentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(core.setGithubCredential(agentCtx, { token: newToken() }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.removeGithubCredential(agentCtx, key()))).toEqual({ kind: 'forbidden' });
    const refused = await domainErrorOf(core.setGithubCredential(fx.ctx, { token: 'ghp_with space' }, key()));
    expect(refused).toEqual(invalid('token', 'invalid_token'));
    expect(JSON.stringify(refused)).not.toContain('space');
    expect(await testDb.db.select().from(githubCredentials).where(eq(githubCredentials.workspaceId, fx.workspaceId))).toEqual([]);
  });
});

describe('[core:github-pull-request-link] the pull requests of a task', () => {
  it('[core:github-pull-request-link] linking writes the pull request in pending, the activity on the task without changing its revision, and enqueues the round; the list reads it by id and by ref', async () => {
    const created = await task();
    const linked = await link(created.id, 'https://github.com/Physalis/App/pull/42/files');
    expect(linked.replayed).toBe(false);
    expect(linked.response).toMatchObject({
      taskId: created.id,
      owner: 'Physalis',
      repo: 'App',
      number: 42,
      url: 'https://github.com/Physalis/App/pull/42',
      title: null,
      state: null,
      authorLogin: null,
      mergedAt: null,
      sync: { state: 'pending', checkedAt: null },
    });
    expect(await queuedRounds()).toBe(1);

    const listed = await core.listTaskPullRequests(fx.ctx, created.ref);
    expect(listed).toEqual({ taskId: created.id, items: [linked.response] });
    expect((await core.listTaskPullRequests(fx.ctx, created.id)).items).toHaveLength(1);
    expect((await core.getTask(fx.ctx, created.id)).revision).toBe(created.revision);

    const history = await core.listTaskActivity(fx.ctx, created.id, {});
    expect(history.items.find((entry) => entry.operation === 'link_pull_request')).toMatchObject({
      operation: 'link_pull_request',
      revision: null,
      changes: [],
      detail: { kind: 'pull_request', pullRequestId: linked.response.id, owner: 'Physalis', repo: 'App', number: 42 },
    });
  });

  it('[core:github-pull-request-link] the same pull request in any case is already linked; another task can link it; owner/repo#n is accepted', async () => {
    const first = await task('First');
    const second = await task('Second');
    await link(first.id, 'https://github.com/Physalis/App/pull/42');
    expect(await domainErrorOf(link(first.id, 'physalis/app#42'))).toEqual(invalid('url', 'already_linked'));
    expect((await link(second.id, 'physalis/app#42')).response).toMatchObject({ owner: 'physalis', repo: 'app', number: 42 });
    expect(await domainErrorOf(link(first.id, 'https://example.com/a/b/pull/1'))).toEqual(invalid('url', 'invalid_pull_request_url'));
  });

  it('[core:github-pull-request-link-refused] the task that does not exist, the archived one and the agent are refused, in this order, writing nothing', async () => {
    const created = await task();
    expect(await domainErrorOf(link(randomUUID(), 'a/b#1'))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listTaskPullRequests(fx.ctx, randomUUID()))).toEqual({ kind: 'not_found', resource: 'task' });
    const agentCtx = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    expect(await domainErrorOf(core.linkPullRequest(agentCtx, created.id, { url: 'a/b#1' }, key()))).toEqual({ kind: 'forbidden' });

    const { response } = await link(created.id, 'a/b#1');
    await archiveTask(testDb.db, created.id);
    expect(await domainErrorOf(link(created.id, 'a/b#2'))).toEqual(invalid('taskId', 'task_archived'));
    expect(await domainErrorOf(core.unlinkPullRequest(fx.ctx, created.id, response.id, key()))).toEqual(invalid('taskId', 'task_archived'));
    expect(await domainErrorOf(core.listTaskPullRequests(fx.ctx, created.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.unlinkPullRequest(fx.ctx, randomUUID(), response.id, key()))).toEqual({ kind: 'not_found', resource: 'task' });
  });

  it('[core:github-pull-request-limit] a task holds 50 pull requests; two links at once at 49 let only one in', async () => {
    const created = await task();
    const rows = Array.from({ length: TASK_PULL_REQUESTS_MAX - 1 }, (_, index) => ({ workspaceId: fx.workspaceId, itemId: created.id, owner: 'octo', repo: 'repo', number: index + 1, linkedByActorId: fx.actorId }));
    await testDb.db.insert(taskPullRequests).values(rows);
    const outcomes = await Promise.allSettled([link(created.id, 'octo/repo#100'), link(created.id, 'octo/repo#101')]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(refused?.reason instanceof DomainFailure ? refused.reason.error : refused?.reason).toEqual(invalid('url', 'pull_requests_limit'));
    expect((await core.listTaskPullRequests(fx.ctx, created.id)).items).toHaveLength(TASK_PULL_REQUESTS_MAX);
  });

  it('[core:github-pull-request-unlink] unlinking deletes it with the activity; a pull request of another task is not found; the purge of the trash deletes the rest', async () => {
    const created = await task();
    const other = await task('Other');
    const { response } = await link(created.id, 'octo/repo#7');
    const kept = await link(created.id, 'octo/repo#8');
    expect(await domainErrorOf(core.unlinkPullRequest(fx.ctx, other.id, response.id, key()))).toEqual({ kind: 'not_found', resource: 'pull_request' });

    expect((await core.unlinkPullRequest(fx.ctx, created.id, response.id, key())).response).toEqual({ id: response.id });
    expect(await domainErrorOf(core.unlinkPullRequest(fx.ctx, created.id, response.id, key()))).toEqual({ kind: 'not_found', resource: 'pull_request' });
    expect((await core.listTaskPullRequests(fx.ctx, created.id)).items.map((item) => item.id)).toEqual([kept.response.id]);
    expect((await operations('unlink_pull_request')).map((entry) => entry.before)).toEqual([{ pullRequestId: response.id, owner: 'octo', repo: 'repo', number: 7 }]);

    await core.deleteTask(fx.ctx, created.id, { expectedRevision: created.revision }, key());
    await testDb.pool.query(`UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = $1`, [created.id]);
    expect(await purgeExpiredTrash(testDb.db, fx.workspaceId, new Date())).toEqual({ purged: 1 });
    expect(await testDb.db.select().from(taskPullRequests).where(eq(taskPullRequests.workspaceId, fx.workspaceId))).toEqual([]);
  });

  it('[core:github-pull-request-link] a queue that does not open, or that fails to enqueue, does not stop the write (the tick finds it)', async () => {
    const created = await task();
    const unopened = createCore(testDb.db, { jobQueue: () => Promise.reject(new Error('queue down')) });
    expect((await unopened.linkPullRequest(fx.ctx, created.id, { url: 'octo/repo#9' }, key())).response.sync.state).toBe('pending');
    const failing = createCore(testDb.db, { jobQueue: { enqueueInTransaction: () => Promise.reject(new Error('insert refused')) } });
    expect((await failing.linkPullRequest(fx.ctx, created.id, { url: 'octo/repo#10' }, key())).response.sync.state).toBe('pending');
    expect((await core.listTaskPullRequests(fx.ctx, created.id)).items.map((item) => item.number)).toEqual([9, 10]);
    expect(await queuedRounds()).toBe(0);
  });
});
