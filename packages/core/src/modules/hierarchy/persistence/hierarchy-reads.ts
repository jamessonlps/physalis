import { HierarchyStatus, notFound, type ExecutionContextInput } from '@physalis/contracts';
import { folders, lists, spaces, statuses, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import type { ListStatusSummary } from '../domain/results.ts';
import { assertActorInWorkspace, folderPathArchived } from '../../../shared/persistence/index.ts';
import { assertListInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const Uuid = z.uuid();

const ListStatuses = z.array(HierarchyStatus.pick({ id: true, name: true, group: true }));

async function visibleListIds(tx: Transaction, workspaceId: string, where: SQL): Promise<string[]> {
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
    .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
    .where(and(eq(lists.workspaceId, workspaceId), isNull(lists.archivedAt), isNull(spaces.archivedAt), sql`not ${folderPathArchived(folders.pathIds)}`, where))
    .orderBy(asc(lists.id));
  return rows.map((row) => row.id);
}

export async function getListStatuses(db: Database, context: ExecutionContextInput, listId: string): Promise<ListStatusSummary[]> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.hierarchyListStatuses, spanAttributes(ctx, FEATURES.hierarchy), () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readTokenScope(tx, ctx);
      const id = Uuid.safeParse(listId);
      if (!id.success) throw new DomainFailure(notFound('list'));
      if ((await visibleListIds(tx, ctx.workspaceId, eq(lists.id, id.data))).length === 0) throw new DomainFailure(notFound('list'));
      await assertListInReadScope(tx, ctx.workspaceId, scope, id.data);
      const rows = await tx
        .select({ id: statuses.id, name: statuses.name, group: statuses.group })
        .from(statuses)
        .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.listId, id.data)))
        .orderBy(asc(statuses.group), asc(statuses.position), asc(statuses.id));
      return ListStatuses.parse(rows);
    }),
  );
}
