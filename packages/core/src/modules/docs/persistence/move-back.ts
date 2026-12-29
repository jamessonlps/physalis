import { DocLocation, type ExecutionContext, type UndoMoveKind, type WorkspaceId } from '@physalis/contracts';
import { activity } from '@physalis/db';
import {
  locateFolderMove,
  locateListMove,
  locateSpaceReorder,
  moveActivity,
  moveFolderInTransaction,
  moveListInTransaction,
  neighborsAtPosition,
  normalizeAgentMoveFolderInput,
  normalizeAgentMoveListInput,
  normalizeAgentReorderSpaceInput,
  reorderSpaceInTransaction,
  structureSiblings,
  type MoveSnapshot,
  type NamedPlace,
  type StructureMoveOutcome,
} from '../../hierarchy/index.ts';
import type { Positioned } from '../../../shared/domain/index.ts';
import type { IndexingQueue, Transaction } from '../../../shared/persistence/index.ts';
import { normalizeAgentMoveDocInput } from '../domain/doc-move.ts';
import type { MoveBackTarget } from '../domain/move-back.ts';
import { docSiblings, locateDocMove, moveDocInTransaction } from './doc-move.ts';

export function siblingsIn(tx: Transaction, workspaceId: WorkspaceId, kind: UndoMoveKind, place: (NamedPlace & { readonly spaceId: string }) | null): Promise<Positioned[]> {
  if (kind === 'space' || place === null) return structureSiblings(tx, workspaceId, { kind: 'space' });
  if (kind === 'doc') return docSiblings(tx, workspaceId, DocLocation.parse({ kind: place.kind, id: place.id }));
  return structureSiblings(tx, workspaceId, { kind, container: { spaceId: place.spaceId, folderId: place.kind === 'folder' ? place.id : null } });
}

export interface MoveBackOptions {
  readonly operation: string;
  readonly compensatedActivityId: string;
  readonly indexing: IndexingQueue | null;
  readonly traceId: string | null;
}

export async function moveBackInTransaction(tx: Transaction, ctx: ExecutionContext, target: MoveBackTarget, options: MoveBackOptions): Promise<boolean> {
  const { request } = target;
  const writer = { ctx, traceId: options.traceId, indexing: options.indexing };
  const neighbors = neighborsAtPosition(await siblingsIn(tx, ctx.workspaceId, target.kind, request.place), { id: target.id, position: request.position });
  const run = async (): Promise<{ readonly itemId: string | null; readonly outcome: StructureMoveOutcome<MoveSnapshot> }> => {
    const place = request.place;
    if (target.kind === 'space' || place === null) {
      const move = normalizeAgentReorderSpaceInput(target.id, { beforeSpaceId: neighbors.before, afterSpaceId: neighbors.after });
      return { itemId: null, outcome: await reorderSpaceInTransaction(tx, writer, await locateSpaceReorder(tx, ctx, move)) };
    }
    const parent = place.kind === 'folder' ? place.id : null;
    switch (target.kind) {
      case 'folder': {
        const move = normalizeAgentMoveFolderInput(target.id, { spaceId: place.spaceId, parentFolderId: parent, beforeFolderId: neighbors.before, afterFolderId: neighbors.after });
        return { itemId: null, outcome: await moveFolderInTransaction(tx, writer, await locateFolderMove(tx, ctx, move)) };
      }
      case 'list': {
        const move = normalizeAgentMoveListInput(target.id, { spaceId: place.spaceId, folderId: parent, beforeListId: neighbors.before, afterListId: neighbors.after });
        return { itemId: null, outcome: await moveListInTransaction(tx, writer, await locateListMove(tx, ctx, move)) };
      }
      case 'doc': {
        const move = normalizeAgentMoveDocInput(target.id, { location: { kind: place.kind, id: place.id }, beforeDocId: neighbors.before, afterDocId: neighbors.after });
        return { itemId: target.id, outcome: await moveDocInTransaction(tx, writer, await locateDocMove(tx, ctx, move)) };
      }
    }
  };
  const { itemId, outcome } = await run();
  if (!outcome.changed) return false;
  await tx.insert(activity).values({
    ...moveActivity(options.operation, itemId, outcome),
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    compensatedActivityId: options.compensatedActivityId,
    traceId: options.traceId,
    sessionId: null,
  });
  return true;
}
