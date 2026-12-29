import {
  LINK_PULL_REQUEST_OPERATION,
  notFound,
  pullRequestUrl,
  TASK_PULL_REQUESTS_MAX,
  TaskPullRequest,
  TaskPullRequestsOutput,
  UNLINK_PULL_REQUEST_OPERATION,
  UnlinkPullRequestResponse,
  validation,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, items, taskPullRequests, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, parseContext, parseTaskLocator } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  assertTaskInReadScope,
  FEATURES,
  findTask,
  inTransaction,
  lockItemLinks,
  personWrite,
  readTokenScope,
  spanAttributes,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import type { JobQueueSource } from '../../../queue/index.ts';
import { normalizeLinkPullRequestInput, normalizeUnlinkPullRequestInput } from '../domain/pull-requests.ts';
import type { LinkPullRequestResult, UnlinkPullRequestResult } from '../domain/results.ts';
import { enqueueGithubSync, resolveGithubQueue } from './github-queue.ts';

const PR_COLUMNS = {
  id: taskPullRequests.id,
  taskId: taskPullRequests.itemId,
  owner: taskPullRequests.owner,
  repo: taskPullRequests.repo,
  number: taskPullRequests.number,
  title: taskPullRequests.title,
  state: taskPullRequests.state,
  authorLogin: taskPullRequests.authorLogin,
  mergedAt: taskPullRequests.mergedAt,
  syncState: taskPullRequests.syncState,
  checkedAt: taskPullRequests.checkedAt,
  createdAt: taskPullRequests.createdAt,
};

const PrRow = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  owner: z.string(),
  repo: z.string(),
  number: z.int(),
  title: z.string().nullable(),
  state: z.string().nullable(),
  authorLogin: z.string().nullable(),
  mergedAt: z.date().nullable(),
  syncState: z.string(),
  checkedAt: z.date().nullable(),
  createdAt: z.date(),
});
type PrRow = z.infer<typeof PrRow>;

const CountRow = z.object({ total: z.int() });

export function taskPullRequestOf(row: PrRow): TaskPullRequest {
  return TaskPullRequest.parse({
    id: row.id,
    taskId: row.taskId,
    owner: row.owner,
    repo: row.repo,
    number: row.number,
    url: pullRequestUrl(row),
    title: row.title,
    state: row.state,
    authorLogin: row.authorLogin,
    mergedAt: row.mergedAt === null ? null : row.mergedAt.toISOString(),
    sync: { state: row.syncState, checkedAt: row.checkedAt === null ? null : row.checkedAt.toISOString() },
    linkedAt: row.createdAt.toISOString(),
  });
}

export async function pullRequestsOfTask(tx: Transaction, workspaceId: WorkspaceId, taskId: string): Promise<TaskPullRequest[]> {
  const rows = await tx
    .select(PR_COLUMNS)
    .from(taskPullRequests)
    .where(and(eq(taskPullRequests.workspaceId, workspaceId), eq(taskPullRequests.itemId, taskId)))
    .orderBy(asc(taskPullRequests.createdAt), asc(taskPullRequests.id))
    .limit(TASK_PULL_REQUESTS_MAX);
  return rows.map((row) => taskPullRequestOf(PrRow.parse(row)));
}

function issue(code: string, path: string): DomainFailure {
  return new DomainFailure(validation([{ path: [path], code }]));
}

export async function listTaskPullRequests(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskPullRequestsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.pullRequestList, spanAttributes(ctx, FEATURES.github), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      return TaskPullRequestsOutput.parse({ taskId: task.id, items: await pullRequestsOfTask(tx, ctx.workspaceId, task.id) });
    });
  });
}

export async function linkPullRequestOutcome(
  db: Database,
  jobQueue: JobQueueSource,
  context: ExecutionContextInput,
  taskId: string,
  input: unknown,
  idempotencyKey: string,
): Promise<LinkPullRequestResult> {
  const queue = await resolveGithubQueue(jobQueue);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.pullRequestLink,
      operation: LINK_PULL_REQUEST_OPERATION,
      normalize: () => normalizeLinkPullRequestInput(taskId, input),
      responseSchema: TaskPullRequest,
      run: async (tx, ctx, request, traceId) => {
        await lockItemLinks(tx, ctx.workspaceId, [request.taskId]);
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const [count] = await tx
          .select({ total: sql<number>`(count(*))::int` })
          .from(taskPullRequests)
          .where(and(eq(taskPullRequests.workspaceId, ctx.workspaceId), eq(taskPullRequests.itemId, task.id)));
        if (CountRow.parse(count).total >= TASK_PULL_REQUESTS_MAX) throw issue('pull_requests_limit', 'url');
        const [created] = await tx
          .insert(taskPullRequests)
          .values({ workspaceId: ctx.workspaceId, itemId: task.id, owner: request.owner, repo: request.repo, number: request.number, linkedByActorId: ctx.actorId })
          .onConflictDoNothing()
          .returning(PR_COLUMNS);
        if (created === undefined) throw issue('already_linked', 'url');
        const linked = taskPullRequestOf(PrRow.parse(created));
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: LINK_PULL_REQUEST_OPERATION,
          itemId: task.id,
          before: null,
          after: { pullRequestId: linked.id, owner: linked.owner, repo: linked.repo, number: linked.number },
          revision: null,
          traceId,
          sessionId: null,
        });
        await enqueueGithubSync(tx, queue, ctx.workspaceId);
        return linked;
      },
    },
    FEATURES.github,
  );
}

export function unlinkPullRequestOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  pullRequestId: string,
  idempotencyKey: string,
): Promise<UnlinkPullRequestResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.pullRequestUnlink,
      operation: UNLINK_PULL_REQUEST_OPERATION,
      normalize: () => normalizeUnlinkPullRequestInput(taskId, pullRequestId),
      responseSchema: UnlinkPullRequestResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId));
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw issue('task_archived', 'taskId');
        const [removed] = await tx
          .delete(taskPullRequests)
          .where(and(eq(taskPullRequests.workspaceId, ctx.workspaceId), eq(taskPullRequests.itemId, task.id), eq(taskPullRequests.id, request.pullRequestId)))
          .returning({ owner: taskPullRequests.owner, repo: taskPullRequests.repo, number: taskPullRequests.number });
        if (removed === undefined) throw new DomainFailure(notFound('pull_request'));
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: UNLINK_PULL_REQUEST_OPERATION,
          itemId: task.id,
          before: { pullRequestId: request.pullRequestId, owner: removed.owner, repo: removed.repo, number: removed.number },
          after: null,
          revision: null,
          traceId,
          sessionId: null,
        });
        return UnlinkPullRequestResponse.parse({ id: request.pullRequestId });
      },
    },
    FEATURES.github,
  );
}
