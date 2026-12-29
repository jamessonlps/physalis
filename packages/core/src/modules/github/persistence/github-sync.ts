import { WorkspaceId, type PullRequestRef } from '@physalis/contracts';
import { githubCredentials, items, taskPullRequests, type Database } from '@physalis/db';
import { NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { SecretsKey } from '../../../shared/domain/index.ts';
import { FEATURES, inTransaction, notifyGithubChanged } from '../../../shared/persistence/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import {
  CLOSED_REFRESH_MINUTES,
  FAILED_RETRY_MINUTES,
  GITHUB_SYNC_BATCH,
  GITHUB_SYNC_BUDGET_MS,
  OPEN_REFRESH_MINUTES,
  withinBudget,
  type GithubClient,
  type PullRequestFetch,
  type PullRequestSnapshot,
} from '../domain/pull-requests.ts';
import { openToken, readCredentialRow } from './github-credential.ts';

export interface GithubSyncSummary {
  readonly requested: number;
  readonly changedTasks: number;
  readonly stopped: 'none' | 'rate_limited' | 'token_rejected' | 'token_unchecked' | 'time_budget';
}

export interface GithubSyncOptions {
  readonly client: GithubClient;
  readonly secretsKey: SecretsKey | undefined;
  readonly now: Date;
  readonly log?: JobLog;
  readonly clock?: () => number;
  readonly budgetMs?: number;
}

function minutesBefore(now: Date, minutes: number): Date {
  return new Date(now.getTime() - minutes * 60_000);
}

function dueCondition(now: Date): SQL {
  const pr = taskPullRequests;
  const credential = githubCredentials;
  const before = (minutes: number) => minutesBefore(now, minutes).toISOString();
  return sql`(
    ${pr.checkedAt} is null
    or (${pr.syncState} = 'ok' and ${pr.state} in ('open', 'draft') and ${pr.checkedAt} < ${before(OPEN_REFRESH_MINUTES)}::timestamptz)
    or (${pr.syncState} = 'ok' and ${pr.state} = 'closed' and ${pr.checkedAt} < ${before(CLOSED_REFRESH_MINUTES)}::timestamptz)
    or (${pr.syncState} in ('no_access', 'error') and ${pr.checkedAt} < ${before(FAILED_RETRY_MINUTES)}::timestamptz)
    or (${pr.syncState} in ('no_token', 'token_rejected') and ${credential.state} in ('pending', 'ok') and ${pr.checkedAt} < ${before(FAILED_RETRY_MINUTES)}::timestamptz)
    or (${credential.workspaceId} is null and ${pr.syncState} <> 'no_token' and ${pr.state} is distinct from 'merged')
    or (${pr.checkedAt} < ${credential.setAt} and ${pr.state} is distinct from 'merged')
  )`;
}

const liveTask = and(eq(items.workspaceId, taskPullRequests.workspaceId), eq(items.id, taskPullRequests.itemId));

export async function workspacesToSyncGithub(db: Database, now: Date): Promise<WorkspaceId[]> {
  const due = await db
    .selectDistinct({ workspaceId: taskPullRequests.workspaceId })
    .from(taskPullRequests)
    .innerJoin(items, liveTask)
    .leftJoin(githubCredentials, eq(githubCredentials.workspaceId, taskPullRequests.workspaceId))
    .where(and(isNull(items.deletedAt), isNull(items.archivedAt), dueCondition(now)));
  const retryBefore = minutesBefore(now, FAILED_RETRY_MINUTES).toISOString();
  const pending = await db
    .select({ workspaceId: githubCredentials.workspaceId })
    .from(githubCredentials)
    .where(and(eq(githubCredentials.state, 'pending'), sql`(${githubCredentials.checkedAt} is null or ${githubCredentials.checkedAt} < ${retryBefore}::timestamptz)`));
  return [...new Set([...due, ...pending].map((row) => row.workspaceId))].sort().map((id) => WorkspaceId.parse(id));
}

const DueRow = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  owner: z.string(),
  repo: z.string(),
  number: z.int(),
  title: z.string().nullable(),
  state: z.string().nullable(),
  authorLogin: z.string().nullable(),
  syncState: z.string(),
  etag: z.string().nullable(),
});
type DueRow = z.infer<typeof DueRow>;

async function dueRows(db: Database, workspaceId: WorkspaceId, now: Date): Promise<DueRow[]> {
  const rows = await db
    .select({
      id: taskPullRequests.id,
      taskId: taskPullRequests.itemId,
      owner: taskPullRequests.owner,
      repo: taskPullRequests.repo,
      number: taskPullRequests.number,
      title: taskPullRequests.title,
      state: taskPullRequests.state,
      authorLogin: taskPullRequests.authorLogin,
      syncState: taskPullRequests.syncState,
      etag: taskPullRequests.etag,
    })
    .from(taskPullRequests)
    .innerJoin(items, liveTask)
    .leftJoin(githubCredentials, eq(githubCredentials.workspaceId, taskPullRequests.workspaceId))
    .where(and(eq(taskPullRequests.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt), dueCondition(now)))
    .orderBy(sql`${taskPullRequests.checkedAt} asc nulls first`, asc(taskPullRequests.id))
    .limit(GITHUB_SYNC_BATCH);
  return rows.map((row) => DueRow.parse(row));
}

interface PullRequestGroup {
  readonly ref: PullRequestRef;
  readonly rows: DueRow[];
}

function groupByPullRequest(rows: readonly DueRow[]): PullRequestGroup[] {
  const groups = new Map<string, PullRequestGroup>();
  for (const row of rows) {
    const key = `${row.owner.toLowerCase()}/${row.repo.toLowerCase()}#${String(row.number)}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { ref: { owner: row.owner, repo: row.repo, number: row.number }, rows: [row] });
    else group.rows.push(row);
  }
  return [...groups.values()];
}

function etagOf(rows: readonly DueRow[]): string | null {
  const etags = new Set(rows.map((row) => (row.syncState === 'ok' ? row.etag : null)));
  return etags.size === 1 ? ([...etags][0] ?? null) : null;
}

function changedBy(row: DueRow, snapshot: PullRequestSnapshot | null, syncState: string): boolean {
  if (row.syncState !== syncState) return true;
  if (snapshot === null) return false;
  return row.title !== snapshot.title || row.state !== snapshot.state || row.authorLogin !== snapshot.authorLogin;
}

interface Read {
  readonly rows: readonly DueRow[];
  readonly syncState: string;
  readonly snapshot: PullRequestSnapshot | null;
  readonly etag: string | null;
  readonly keepEtag: boolean;
}

async function writeReads(db: Database, workspaceId: WorkspaceId, reads: readonly Read[], now: Date): Promise<number> {
  const pending = reads.filter((read) => read.rows.length > 0);
  if (pending.length === 0) return 0;
  return inTransaction(db, async (tx) => {
    const changed = new Set<string>();
    for (const read of pending) {
      const snapshot = read.snapshot;
      await tx
        .update(taskPullRequests)
        .set({
          syncState: read.syncState,
          checkedAt: now,
          ...(read.keepEtag ? {} : { etag: read.etag }),
          ...(snapshot === null
            ? {}
            : {
                title: snapshot.title,
                state: snapshot.state,
                authorLogin: snapshot.authorLogin,
                mergedAt: sql`${snapshot.mergedAt}::timestamptz`,
                prUpdatedAt: sql`${snapshot.updatedAt}::timestamptz`,
              }),
        })
        .where(and(eq(taskPullRequests.workspaceId, workspaceId), inArray(taskPullRequests.id, read.rows.map((row) => row.id))));
      for (const row of read.rows) if (changedBy(row, snapshot, read.syncState)) changed.add(row.taskId);
    }
    const tasks = [...changed].sort();
    for (const taskId of tasks) await notifyGithubChanged(tx, workspaceId, taskId);
    return tasks.length;
  });
}

function marked(rows: readonly DueRow[], syncState: 'no_token' | 'token_rejected'): Read {
  return { rows, syncState, snapshot: null, etag: null, keepEtag: true };
}

function readOf(rows: readonly DueRow[], fetched: Exclude<PullRequestFetch, { kind: 'unauthorized' | 'rate_limited' }>): Read {
  switch (fetched.kind) {
    case 'ok':
      return { rows, syncState: 'ok', snapshot: fetched.snapshot, etag: fetched.etag, keepEtag: false };
    case 'not_modified':
      return { rows, syncState: 'ok', snapshot: null, etag: null, keepEtag: true };
    case 'no_access':
    case 'error':
      return { rows, syncState: fetched.kind, snapshot: null, etag: null, keepEtag: false };
  }
}

async function recordVerdict(db: Database, workspaceId: WorkspaceId, nonce: Buffer, verdict: { readonly login: string } | 'rejected', now: Date): Promise<void> {
  await inTransaction(db, async (tx) => {
    const updated = await tx
      .update(githubCredentials)
      .set(verdict === 'rejected' ? { state: 'rejected', login: null, checkedAt: now } : { state: 'ok', login: verdict.login, checkedAt: now })
      .where(and(eq(githubCredentials.workspaceId, workspaceId), eq(githubCredentials.nonce, nonce)))
      .returning({ workspaceId: githubCredentials.workspaceId });
    if (updated.length > 0) await notifyGithubChanged(tx, workspaceId, workspaceId);
  });
}

async function recordUnopenedAttempt(db: Database, workspaceId: WorkspaceId, nonce: Buffer, now: Date): Promise<void> {
  await db
    .update(githubCredentials)
    .set({ checkedAt: now })
    .where(and(eq(githubCredentials.workspaceId, workspaceId), eq(githubCredentials.nonce, nonce), eq(githubCredentials.state, 'pending')));
}

export async function syncGithubWorkspace(db: Database, workspaceId: WorkspaceId, options: GithubSyncOptions): Promise<GithubSyncSummary> {
  const { client, now } = options;
  const clock = options.clock ?? (() => performance.now());
  const budgetMs = options.budgetMs ?? GITHUB_SYNC_BUDGET_MS;
  const startedAt = clock();
  return withSpan(SPAN_NAMES.githubSync, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.github }, async () => {
    const credential = await inTransaction(db, (tx) => readCredentialRow(tx, workspaceId));
    const token = credential === undefined ? null : openToken(options.secretsKey, workspaceId, credential);
    if (credential === undefined || token === null) {
      if (credential?.state === 'pending') await recordUnopenedAttempt(db, workspaceId, credential.nonce, now);
      const changedTasks = await writeReads(db, workspaceId, [marked(await dueRows(db, workspaceId, now), 'no_token')], now);
      return { requested: 0, changedTasks, stopped: 'none' };
    }
    let refused = credential.state === 'rejected';
    if (credential.state === 'pending') {
      const viewer = await client.viewer(token);
      if (viewer.kind === 'error') return { requested: 0, changedTasks: 0, stopped: 'token_unchecked' };
      await recordVerdict(db, workspaceId, credential.nonce, viewer.kind === 'ok' ? { login: viewer.login } : 'rejected', now);
      refused = viewer.kind === 'unauthorized';
    }
    const due = await dueRows(db, workspaceId, now);
    if (refused) return { requested: 0, changedTasks: await writeReads(db, workspaceId, [marked(due, 'token_rejected')], now), stopped: 'none' };

    const groups = groupByPullRequest(due);
    const reads: Read[] = [];
    let requested = 0;
    let stopped: GithubSyncSummary['stopped'] = 'none';
    for (const [index, group] of groups.entries()) {
      if (!withinBudget(startedAt, clock(), budgetMs)) {
        options.log?.warn({ requested_count: requested }, 'github round time budget reached');
        stopped = 'time_budget';
        break;
      }
      requested += 1;
      const fetched = await client.pullRequest(token, group.ref, etagOf(group.rows));
      if (fetched.kind === 'unauthorized') {
        await recordVerdict(db, workspaceId, credential.nonce, 'rejected', now);
        reads.push(marked(groups.slice(index).flatMap((rest) => rest.rows), 'token_rejected'));
        stopped = 'token_rejected';
        break;
      }
      if (fetched.kind === 'rate_limited') {
        options.log?.warn({ requested_count: requested }, 'github rate limit reached');
        stopped = 'rate_limited';
        break;
      }
      reads.push(readOf(group.rows, fetched));
    }
    return { requested, changedTasks: await writeReads(db, workspaceId, reads, now), stopped };
  });
}
