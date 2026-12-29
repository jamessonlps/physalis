import { notFound, type DocLocation, type WorkspaceId } from '@physalis/contracts';
import { docs, items } from '@physalis/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { ReadScope, TargetChain } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { docInReach, docInScope, type Transaction } from '../../../shared/persistence/index.ts';
import { assertSpaceExists, locateList, locateRoot } from '../../hierarchy/index.ts';
import type { DocLocator } from '../domain/docs.ts';

export async function locateDocLocation(tx: Transaction, workspaceId: WorkspaceId, location: DocLocation): Promise<TargetChain> {
  switch (location.kind) {
    case 'space':
      await assertSpaceExists(tx, workspaceId, location.id);
      return { spaceId: location.id, folderIds: [], listId: null };
    case 'folder':
      return locateRoot(tx, workspaceId, { kind: 'folder', id: location.id }, false);
    case 'list':
      return locateList(tx, workspaceId, location.id);
  }
}

export async function assertDocInScope(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, locator: DocLocator): Promise<void> {
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        eq(items.type, 'doc'),
        isNull(items.deletedAt),
        isNull(items.archivedAt),
        locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
        docInScope(workspaceId, scope),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('doc'));
}

export async function assertDocInReach(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, locator: DocLocator): Promise<void> {
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        eq(items.type, 'doc'),
        locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
        docInReach(workspaceId, scope),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound('doc'));
}

export async function findDocId(tx: Transaction, workspaceId: WorkspaceId, locator: DocLocator): Promise<string> {
  const [row] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'), locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref)));
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  return row.id;
}
