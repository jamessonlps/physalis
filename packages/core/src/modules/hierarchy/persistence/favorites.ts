import {
  FavoriteWriteResponse,
  forbidden,
  ListFavoritesOutput,
  notFound,
  validation,
  type ExecutionContext,
  type ListId,
  type TaskId,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { favorites, items, lists, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { FavoriteTargetInput, FavoriteWriteResult } from '../domain/results.ts';
import {
  normalizeFavoriteTarget,
  SET_FAVORITE_OPERATION,
  UNSET_FAVORITE_OPERATION,
  type NormalizedFavoriteTarget,
} from '../domain/favorites.ts';
import { assertActorInWorkspace, locateTaskBy } from '../../../shared/persistence/index.ts';
import { assertListRecorded } from './access.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const ListRow = z.object({ listId: z.uuid(), createdAt: z.date() });
const TaskRow = z.object({ taskId: z.uuid(), ref: z.string(), title: z.string(), createdAt: z.date() });

export async function listFavorites(db: Database, context: ExecutionContextInput): Promise<ListFavoritesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.favoriteList, spanAttributes(ctx, FEATURES.favorites), async () =>
    inTransaction(db, async (tx) => {
      if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
      const listRows = await tx
        .select({ listId: favorites.listId, createdAt: favorites.createdAt })
        .from(favorites)
        .innerJoin(lists, and(eq(lists.workspaceId, favorites.workspaceId), eq(lists.id, favorites.listId)))
        .where(and(eq(favorites.workspaceId, ctx.workspaceId), eq(favorites.actorId, ctx.actorId), isNull(lists.archivedAt)))
        .orderBy(asc(favorites.createdAt), asc(favorites.id));
      const taskRows = await tx
        .select({ taskId: items.id, ref: items.ref, title: items.title, createdAt: favorites.createdAt })
        .from(favorites)
        .innerJoin(items, and(eq(items.workspaceId, favorites.workspaceId), eq(items.id, favorites.itemId)))
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .where(
          and(
            eq(favorites.workspaceId, ctx.workspaceId),
            eq(favorites.actorId, ctx.actorId),
            isNull(items.deletedAt),
            isNull(items.archivedAt),
          ),
        )
        .orderBy(asc(favorites.createdAt), asc(favorites.id));
      return ListFavoritesOutput.parse({
        lists: listRows.map((row) => {
          const parsed = ListRow.parse(row);
          return { listId: parsed.listId, favoritedAt: parsed.createdAt.toISOString() };
        }),
        tasks: taskRows.map((row) => {
          const parsed = TaskRow.parse(row);
          return { taskId: parsed.taskId, ref: parsed.ref, title: parsed.title, favoritedAt: parsed.createdAt.toISOString() };
        }),
      });
    }),
  );
}

async function assertTaskTarget(tx: Transaction, workspaceId: WorkspaceId, locator: string, forSet: boolean): Promise<TaskId> {
  const task = await locateTaskBy(tx, workspaceId, locator);
  if (task === undefined) throw new DomainFailure(notFound('task'));
  if (forSet && task.archived) throw new DomainFailure(validation([{ path: ['id'], code: 'task_archived' }]));
  return task.id;
}

async function assertListTarget(tx: Transaction, workspaceId: WorkspaceId, target: Extract<NormalizedFavoriteTarget, { kind: 'list' }>, forSet: boolean): Promise<void> {
  if (!forSet) return assertListRecorded(tx, workspaceId, target.id);
  const [row] = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, target.id), isNull(lists.archivedAt)));
  if (row === undefined) throw new DomainFailure(notFound('list'));
}

type ResolvedFavoriteTarget = { readonly kind: 'list'; readonly id: ListId } | { readonly kind: 'task'; readonly id: TaskId };

async function assertTarget(tx: Transaction, workspaceId: WorkspaceId, target: NormalizedFavoriteTarget, forSet: boolean): Promise<ResolvedFavoriteTarget> {
  if (target.kind === 'list') {
    await assertListTarget(tx, workspaceId, target, forSet);
    return target;
  }
  return { kind: 'task', id: await assertTaskTarget(tx, workspaceId, target.id, forSet) };
}

function favoriteOf(ctx: ExecutionContext, target: ResolvedFavoriteTarget) {
  return and(
    eq(favorites.workspaceId, ctx.workspaceId),
    eq(favorites.actorId, ctx.actorId),
    target.kind === 'list' ? eq(favorites.listId, target.id) : eq(favorites.itemId, target.id),
  );
}

export function setFavoriteOutcome(
  db: Database,
  context: ExecutionContextInput,
  target: FavoriteTargetInput,
  idempotencyKey: string,
): Promise<FavoriteWriteResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.favoriteSet,
      operation: SET_FAVORITE_OPERATION,
      normalize: () => normalizeFavoriteTarget(target),
      responseSchema: FavoriteWriteResponse,
      run: async (tx, ctx, request) => {
        const target = await assertTarget(tx, ctx.workspaceId, request, true);
        await tx
          .insert(favorites)
          .values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            listId: target.kind === 'list' ? target.id : null,
            itemId: target.kind === 'task' ? target.id : null,
          })
          .onConflictDoNothing();
        return FavoriteWriteResponse.parse({ kind: target.kind, id: target.id, favorite: true });
      },
    },
    FEATURES.favorites,
  );
}

export function unsetFavoriteOutcome(
  db: Database,
  context: ExecutionContextInput,
  target: FavoriteTargetInput,
  idempotencyKey: string,
): Promise<FavoriteWriteResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.favoriteUnset,
      operation: UNSET_FAVORITE_OPERATION,
      normalize: () => normalizeFavoriteTarget(target),
      responseSchema: FavoriteWriteResponse,
      run: async (tx, ctx, request) => {
        const target = await assertTarget(tx, ctx.workspaceId, request, false);
        await tx.delete(favorites).where(favoriteOf(ctx, target));
        return FavoriteWriteResponse.parse({ kind: target.kind, id: target.id, favorite: false });
      },
    },
    FEATURES.favorites,
  );
}
