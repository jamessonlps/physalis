import { JOB_PAYLOAD_VERSION } from '@physalis/contracts';
import { taskPullRequests } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { startFakeGithub, type FakeGithub } from '@physalis/testing/github';
import { eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GITHUB_SYNC_EVERY_SECONDS, openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { createCore } from '../../../create-core.ts';
import { deadLetterName, GITHUB_SYNC, openQueueRuntime, QUEUES, type JobLog, type QueueRuntime } from '../../../queue/index.ts';
import { createSecretsKey } from '../../../shared/domain/index.ts';

const TOKEN = `github_pat_${randomBytes(12).toString('hex')}`;
const secretsKey = createSecretsKey(randomBytes(32));

let testDb: TestDb;
let github: FakeGithub;
let bindings: JobBindings;
let idle: JobBindings;
let fx: CoreFixture;
const running: QueueRuntime[] = [];
const silent: JobLog = { info: () => undefined, warn: () => undefined, error: () => undefined };
const onlyGithub = (entry: { readonly queue: string }) => entry.queue === GITHUB_SYNC.name;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  github = await startFakeGithub({ tokens: { [TOKEN]: 'octocat' } });
  bindings = openJobBindings(testDb.connectionString, { github: { apiUrl: github.url }, secretsKey });
  idle = openJobBindings(testDb.connectionString);
});

afterAll(async () => {
  await bindings.close();
  await idle.close();
  await github.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the GitHub job');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
});

const key = () => `github-job-${randomUUID()}`;

describe('[core:github-job-in-runtime] the github-sync job through the real runtime', () => {
  it('[core:github-job-in-runtime] the queue is in the registry, short, installed with the dead letter, and the tick runs every minute', async () => {
    expect(QUEUES.map((queue) => queue.name)).toContain('github-sync');
    expect(GITHUB_SYNC.options?.policy).toBe('short');
    expect(bindings.handlers.map((handler) => handler.queue)).toContain('github-sync');
    expect(bindings.ticks.find(onlyGithub)?.everySeconds).toBe(GITHUB_SYNC_EVERY_SECONDS);
    expect(GITHUB_SYNC_EVERY_SECONDS).toBe(60);
    const installed = await testDb.pool.query<{ name: string }>(`SELECT name FROM pgboss.queue WHERE name = ANY($1) ORDER BY name`, [['github-sync', deadLetterName('github-sync')]]);
    expect(installed.rows.map((row) => row.name)).toEqual(['github-sync', 'github-sync.dead']);
  });

  it('[core:github-job-in-runtime] the tick enqueues the workspace with a pull request to read and the handler reads it from GitHub', async () => {
    const core = createCore(testDb.db, { secretsKey });
    github.setPullRequest({ owner: 'Physalis', repo: 'App', number: 7, title: 'By the worker', state: 'open', draft: true });
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Com PR' });
    await core.setGithubCredential(fx.ctx, { token: TOKEN }, key());
    await core.linkPullRequest(fx.ctx, task.id, { url: 'https://github.com/Physalis/App/pull/7' }, key());

    const tick = bindings.ticks.find(onlyGithub);
    expect((await tick?.payloads(new Date()))?.some((payload) => payload.workspaceId === fx.workspaceId)).toBe(true);
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: QUEUES,
      handlers: bindings.handlers.filter(onlyGithub),
      ticks: bindings.ticks.filter(onlyGithub),
      tickEverySeconds: 3600,
      pollingIntervalSeconds: 0.5,
      log: silent,
    });
    running.push(runtime);
    await runtime.start();
    await waitFor(
      async () => {
        const [row] = await testDb.db.select({ state: taskPullRequests.state }).from(taskPullRequests).where(eq(taskPullRequests.workspaceId, fx.workspaceId));
        return row?.state === 'draft';
      },
      { timeoutMs: 20_000, description: 'the pull request read by the worker' },
    );
    expect((await core.readGithubSettings(fx.ctx)).credential).toMatchObject({ state: 'ok', login: 'octocat' });
  });

  it('[core:github-job-in-runtime] without GitHub configured the tick enqueues nothing and the handler does nothing', async () => {
    const core = createCore(testDb.db, { secretsKey });
    await core.setGithubCredential(fx.ctx, { token: TOKEN }, key());
    expect(await idle.ticks.find(onlyGithub)?.payloads(new Date())).toEqual([]);
    const handler = idle.handlers.find(onlyGithub);
    const ctx = { jobId: randomUUID(), queue: GITHUB_SYNC.name, attempt: 1, lastAttempt: false, signal: new AbortController().signal, log: silent };
    expect(await handler?.execute({ version: JOB_PAYLOAD_VERSION, workspaceId: fx.workspaceId }, ctx)).toBe('done');
    expect((await core.readGithubSettings(fx.ctx)).credential.state).toBe('pending');
  });
});
