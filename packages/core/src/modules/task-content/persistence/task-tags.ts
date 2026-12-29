import {
  notFound,
  SetTaskTagsResponse,
  TagId,
  TaskTagsOutput,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type SetTaskTagsInput,
  type TaskOutput,
  type ValidationIssue,
} from '@physalis/contracts';
import { activity, itemTags, items, tags, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { SetTaskTagsResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  ADD_TAG_OPERATION,
  diffTagSets,
  normalizeSetTaskTagsInput,
  REMOVE_TAG_OPERATION,
  SET_TASK_TAGS_OPERATION,
} from '../domain/tags.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { tagsFor } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const AppliedRow = z.object({ tagId: TagId, position: z.int(), name: z.string() });
const LockedTag = z.object({ id: TagId, name: z.string() });

export async function listTaskTags(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskTagsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskTagsList, spanAttributes(ctx, FEATURES.tags), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);
      return TaskTagsOutput.parse({ items: (await tagsFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? [] });
    });
  });
}

export interface AppliedTaskTags {
  readonly before: readonly TagId[];
  readonly after: readonly TagId[];
  readonly changed: boolean;
}

export interface ContentWriteOrigin {
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly revision?: number;
}

export async function applyTaskTags(
  tx: Transaction,
  ctx: ExecutionContext,
  task: TaskOutput,
  tagIds: readonly TagId[],
  origin: ContentWriteOrigin,
): Promise<AppliedTaskTags> {
  const alreadyApplied = tx
    .select({ id: itemTags.tagId })
    .from(itemTags)
    .where(and(eq(itemTags.workspaceId, ctx.workspaceId), eq(itemTags.itemId, task.id)));
  const locked = (
    await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.workspaceId, ctx.workspaceId), or(inArray(tags.id, [...tagIds]), inArray(tags.id, alreadyApplied))))
      .orderBy(asc(tags.id))
      .for('key share')
  ).map((row) => LockedTag.parse(row));
  const names = new Map(locked.map((tag) => [tag.id, tag.name]));

  const unknown: ValidationIssue[] = [];
  const requested: { id: TagId; name: string }[] = [];
  tagIds.forEach((id, index) => {
    const name = names.get(id);
    if (name === undefined) unknown.push({ path: ['tagIds', index], code: 'unknown_tag' });
    else requested.push({ id, name });
  });
  if (unknown.length > 0) throw new DomainFailure(validation(unknown));

  const current = (
    await tx
      .select({ tagId: itemTags.tagId, position: itemTags.position, name: tags.name })
      .from(itemTags)
      .innerJoin(tags, and(eq(tags.workspaceId, itemTags.workspaceId), eq(tags.id, itemTags.tagId)))
      .where(and(eq(itemTags.workspaceId, ctx.workspaceId), eq(itemTags.itemId, task.id)))
      .orderBy(asc(itemTags.position), asc(itemTags.tagId))
  ).map((row) => AppliedRow.parse(row));
  const diff = diffTagSets(
    current.map((row) => row.tagId),
    tagIds,
  );
  const added = new Set(diff.added);
  const removed = new Set(diff.removed);
  const changed = diff.added.length > 0 || diff.removed.length > 0 || diff.reordered;

  if (diff.removed.length > 0) {
    await tx
      .delete(itemTags)
      .where(and(eq(itemTags.workspaceId, ctx.workspaceId), eq(itemTags.itemId, task.id), inArray(itemTags.tagId, [...diff.removed])));
  }
  if (changed) {
    const stored = new Map(current.map((row) => [row.tagId, row.position]));
    for (const [position, tagId] of tagIds.entries()) {
      const was = stored.get(tagId);
      if (was === undefined) {
        await tx.insert(itemTags).values({ workspaceId: ctx.workspaceId, itemId: task.id, tagId, position });
      } else if (was !== position) {
        await tx
          .update(itemTags)
          .set({ position })
          .where(and(eq(itemTags.workspaceId, ctx.workspaceId), eq(itemTags.itemId, task.id), eq(itemTags.tagId, tagId)));
      }
    }
  }
  const base = { workspaceId: ctx.workspaceId, actorId: ctx.actorId, itemId: task.id, revision: origin.revision ?? null, traceId: origin.traceId, sessionId: origin.sessionId };
  for (const row of current.filter((tag) => removed.has(tag.tagId))) {
    await tx.insert(activity).values({ ...base, operation: REMOVE_TAG_OPERATION, before: { tagId: row.tagId, name: row.name }, after: null });
  }
  for (const tag of requested.filter((candidate) => added.has(candidate.id))) {
    await tx.insert(activity).values({ ...base, operation: ADD_TAG_OPERATION, before: null, after: { tagId: tag.id, name: tag.name } });
  }
  return { before: current.map((row) => row.tagId), after: [...tagIds], changed };
}

export function setTaskTagsOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: SetTaskTagsInput,
  idempotencyKey: string,
): Promise<SetTaskTagsResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskTagsSet,
      operation: SET_TASK_TAGS_OPERATION,
      normalize: () => normalizeSetTaskTagsInput(taskId, input),
      responseSchema: SetTaskTagsResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId), 'no key update');
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
        await applyTaskTags(tx, ctx, task, request.tagIds, { traceId, sessionId: null });
        return SetTaskTagsResponse.parse({ id: task.id, ref: task.ref, tagIds: request.tagIds });
      },
    },
    FEATURES.tags,
  );
}
