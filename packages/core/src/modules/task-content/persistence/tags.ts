import {
  CreateTagResponse,
  DeleteTagResponse,
  ListTagsOutput,
  notFound,
  Tag,
  UpdateTagResponse,
  validation,
  type CategoryColor,
  type CreateTagInput,
  type ExecutionContextInput,
  type UpdateTagInput,
} from '@physalis/contracts';
import { activity, itemTags, items, tags, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateTagResult, DeleteTagResult, UpdateTagResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  CREATE_TAG_OPERATION,
  DELETE_TAG_OPERATION,
  normalizeCreateTagInput,
  normalizeDeleteTagInput,
  normalizeUpdateTagInput,
  UPDATE_TAG_OPERATION,
} from '../domain/tags.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { pruneTagFromViews } from '../../hierarchy/index.ts';
import { isNameTakenViolation } from '../../../shared/persistence/index.ts';

function nameTaken(): DomainFailure {
  return new DomainFailure(validation([{ path: ['name'], code: 'name_taken' }]));
}

const UsageRow = z.object({ id: z.uuid(), name: z.string(), color: z.string(), taskCount: z.int().min(0) });

export async function listTags(db: Database, context: ExecutionContextInput): Promise<ListTagsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.tagList, spanAttributes(ctx, FEATURES.tags), async () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const rows = await tx
        .select({ id: tags.id, name: tags.name, color: tags.color, taskCount: sql<number>`(count(${tasks.itemId}))::int` })
        .from(tags)
        .leftJoin(itemTags, and(eq(itemTags.workspaceId, tags.workspaceId), eq(itemTags.tagId, tags.id)))
        .leftJoin(
          items,
          and(eq(items.workspaceId, itemTags.workspaceId), eq(items.id, itemTags.itemId), isNull(items.deletedAt), isNull(items.archivedAt)),
        )
        .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .where(eq(tags.workspaceId, ctx.workspaceId))
        .groupBy(tags.id)
        .orderBy(asc(tags.createdAt), asc(tags.id));
      return ListTagsOutput.parse({ items: rows.map((row) => UsageRow.parse(row)) });
    }),
  );
}

export function createTagOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateTagInput,
  idempotencyKey: string,
): Promise<CreateTagResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.tagCreate,
      operation: CREATE_TAG_OPERATION,
      normalize: () => normalizeCreateTagInput(input),
      responseSchema: CreateTagResponse,
      run: async (tx, ctx, request, traceId) => {
        const [row] = await tx
          .insert(tags)
          .values({ workspaceId: ctx.workspaceId, name: request.name, color: request.color })
          .onConflictDoNothing()
          .returning({ id: tags.id, name: tags.name, color: tags.color });
        if (row === undefined) throw nameTaken();
        const created = Tag.parse(row);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: CREATE_TAG_OPERATION,
          itemId: null,
          before: null,
          after: created,
          revision: null,
          traceId,
          sessionId: null,
        });
        return created;
      },
    },
    FEATURES.tags,
  );
}

export function updateTagOutcome(
  db: Database,
  context: ExecutionContextInput,
  tagId: string,
  input: UpdateTagInput,
  idempotencyKey: string,
): Promise<UpdateTagResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.tagUpdate,
      operation: UPDATE_TAG_OPERATION,
      normalize: () => normalizeUpdateTagInput(tagId, input),
      responseSchema: UpdateTagResponse,
      run: async (tx, ctx, request, traceId) => {
        const [found] = await tx
          .select({ id: tags.id, name: tags.name, color: tags.color })
          .from(tags)
          .where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.id, request.tagId)))
          .for('no key update');
        if (found === undefined) throw new DomainFailure(notFound('tag'));
        const current = Tag.parse(found);
        const name = request.name ?? current.name;
        const color: CategoryColor = request.color ?? current.color;
        const nameChanged = name !== current.name;
        const colorChanged = color !== current.color;
        if (nameChanged || colorChanged) {
          try {
            await tx
              .update(tags)
              .set({ name, color })
              .where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.id, current.id)));
          } catch (error) {
            if (isNameTakenViolation(error)) throw nameTaken();
            throw error;
          }
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            operation: UPDATE_TAG_OPERATION,
            itemId: null,
            before: { id: current.id, ...(nameChanged ? { name: current.name } : {}), ...(colorChanged ? { color: current.color } : {}) },
            after: { id: current.id, ...(nameChanged ? { name } : {}), ...(colorChanged ? { color } : {}) },
            revision: null,
            traceId,
            sessionId: null,
          });
        }
        return Tag.parse({ id: current.id, name, color });
      },
    },
    FEATURES.tags,
  );
}

export function deleteTagOutcome(
  db: Database,
  context: ExecutionContextInput,
  tagId: string,
  idempotencyKey: string,
): Promise<DeleteTagResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.tagDelete,
      operation: DELETE_TAG_OPERATION,
      normalize: () => normalizeDeleteTagInput(tagId),
      responseSchema: DeleteTagResponse,
      run: async (tx, ctx, request, traceId) => {
        const [found] = await tx
          .select({ id: tags.id, name: tags.name, color: tags.color })
          .from(tags)
          .where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.id, request.tagId)))
          .for('update');
        if (found === undefined) throw new DomainFailure(notFound('tag'));
        const current = Tag.parse(found);
        await pruneTagFromViews(tx, ctx.workspaceId, current.id);
        await tx.delete(tags).where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.id, current.id)));
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: DELETE_TAG_OPERATION,
          itemId: null,
          before: current,
          after: null,
          revision: null,
          traceId,
          sessionId: null,
        });
        return DeleteTagResponse.parse({ id: current.id });
      },
    },
    FEATURES.tags,
  );
}
