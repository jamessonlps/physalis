import { AgentMoveDocResponse, conflict, DocLocation, MoveDocResponse, notFound, type ExecutionContext, type ExecutionContextInput, type MoveDocInput } from '@physalis/contracts';
import { docs, items, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, type Positioned } from '../../../shared/domain/index.ts';
import {
  enqueueIndexing,
  executeIdempotentWrite,
  FEATURES,
  lockWorkspaceStructure,
  resolveIndexingQueue,
  rootOnly,
  type IndexingSource,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import {
  decidePolicyChange,
  groupPlacedPosition,
  locateActivePlace,
  lockSpacePolicies,
  moveActivity,
  planSiblingPlacement,
  writeAgentMove,
  type MoveChains,
  type SpacePolicies,
  type StructureMoveOutcome,
  type StructureMoveWriter,
} from '../../hierarchy/index.ts';
import { MOVE_DOC_OPERATION, normalizeAgentMoveDocInput, normalizeMoveDocInput, sameDocLocation, type NeighborDocText, type NormalizedMoveDoc } from '../domain/doc-move.ts';
import { parseDocLocator, type DocLocator } from '../domain/docs.ts';
import type { AgentMoveDocResult, MoveDocResult } from '../domain/results.ts';
import { assertDocInScope } from './access.ts';
import { docGroup } from './doc-positions.ts';

export type DocSnapshot = {
  readonly id: string;
  readonly ref: string;
  readonly location: DocLocation;
  readonly spaceId: string;
  readonly position: string;
};

export interface LocatedDocMove {
  readonly request: NormalizedMoveDoc;
  readonly doc: DocSnapshot;
  readonly chains: MoveChains;
  readonly policies: SpacePolicies | null;
}

const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  position: z.string(),
  location: z
    .object({ spaceId: z.uuid().nullable(), folderId: z.uuid().nullable(), listId: z.uuid().nullable() })
    .transform((row): unknown => {
      if (row.spaceId !== null) return { kind: 'space', id: row.spaceId };
      if (row.folderId !== null) return { kind: 'folder', id: row.folderId };
      return { kind: 'list', id: row.listId };
    })
    .pipe(DocLocation),
});

function locatorCondition(locator: DocLocator) {
  return locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref);
}

export async function locateDocMove(tx: Transaction, ctx: ExecutionContext, request: NormalizedMoveDoc): Promise<LocatedDocMove> {
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const [row] = await tx
    .select({ id: items.id, ref: items.ref, position: docs.position, location: { spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId } })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, ctx.workspaceId), isNull(items.archivedAt), isNull(items.deletedAt), locatorCondition(request.locator)));
  if (row === undefined) throw new DomainFailure(notFound('doc'));
  const found = DocRow.parse(row);
  const origin = await locateActivePlace(tx, ctx.workspaceId, found.location, 'doc');
  const destination = await locateActivePlace(tx, ctx.workspaceId, request.location);
  const fromSpace = z.uuid().parse(origin.spaceId);
  const toSpace = z.uuid().parse(destination.spaceId);
  const policies = fromSpace === toSpace ? null : await lockSpacePolicies(tx, ctx.workspaceId, fromSpace, toSpace);
  await tx.execute(sql`select item_id from docs where workspace_id = ${ctx.workspaceId}::uuid and item_id = ${found.id}::uuid for no key update`);
  return { request, doc: { ...found, spaceId: fromSpace }, chains: { origin, destination }, policies };
}

export type DocSibling = Positioned & { readonly ref: string };

export async function docSiblings(tx: Transaction, workspaceId: string, place: DocLocation): Promise<DocSibling[]> {
  const column = { space: docs.spaceId, folder: docs.folderId, list: docs.listId }[place.kind];
  return tx
    .select({ id: docs.itemId, position: docs.position, ref: items.ref })
    .from(docs)
    .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
    .where(and(eq(docs.workspaceId, workspaceId), eq(column, place.id), isNull(items.archivedAt), isNull(items.deletedAt)))
    .orderBy(asc(docs.position), asc(docs.itemId));
}

function neighborId(siblings: readonly DocSibling[], neighbor: NeighborDocText | null): string | null {
  if (neighbor === null) return null;
  const locator = parseDocLocator(neighbor);
  if (locator.by === 'id') return locator.id;
  const sibling = siblings.find((candidate) => candidate.ref === locator.ref);
  if (sibling === undefined) throw new DomainFailure(conflict('order'));
  return sibling.id;
}

export async function moveDocInTransaction(tx: Transaction, writer: StructureMoveWriter, located: LocatedDocMove): Promise<StructureMoveOutcome<DocSnapshot>> {
  const { request, doc, chains, policies } = located;
  const { workspaceId } = writer.ctx;
  if (policies !== null) decidePolicyChange(policies.from, policies.to, request.aiPolicyChange);
  const siblings = await docSiblings(tx, workspaceId, request.location);
  const placement = planSiblingPlacement(siblings, doc.id, { before: neighborId(siblings, request.beforeDocId), after: neighborId(siblings, request.afterDocId) });
  if (placement.unchanged) return { before: doc, after: doc, changed: false, chains };
  const position = await groupPlacedPosition(tx, docGroup(workspaceId, request.location), placement);
  const { location } = request;
  await tx
    .update(docs)
    .set({
      spaceId: location.kind === 'space' ? location.id : null,
      folderId: location.kind === 'folder' ? location.id : null,
      listId: location.kind === 'list' ? location.id : null,
      position,
    })
    .where(and(eq(docs.workspaceId, workspaceId), eq(docs.itemId, doc.id)));
  if (!sameDocLocation(doc.location, location)) {
    await tx.update(items).set({ updatedAt: sql`now()` }).where(and(eq(items.workspaceId, workspaceId), eq(items.id, doc.id)));
  }
  const spaceId = z.uuid().parse(chains.destination.spaceId);
  await enqueueIndexing(tx, writer.indexing, workspaceId, spaceId === doc.spaceId ? [] : [doc.id]);
  return { before: doc, after: { ...doc, location, spaceId, position }, changed: true, chains };
}

export function moveDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  input: MoveDocInput,
  idempotencyKey: string,
  indexing: IndexingSource | null,
): Promise<MoveDocResult> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'person',
    span: SPAN_NAMES.docMove,
    feature: FEATURES.docs,
    operation: MOVE_DOC_OPERATION,
    normalize: () => normalizeMoveDocInput(doc, input),
    hash: (request) => request,
    storedSchema: MoveDocResponse,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request, traceId, prepared, recordActivity }) => {
      const located = await locateDocMove(tx, ctx, request);
      const outcome = await moveDocInTransaction(tx, { ctx, traceId, indexing: prepared }, located);
      if (outcome.changed) await recordActivity({ ...moveActivity(MOVE_DOC_OPERATION, located.doc.id, outcome), sessionId: null });
      const response = MoveDocResponse.parse({ id: located.doc.id, ref: located.doc.ref, location: outcome.after.location });
      return { stored: response, fresh: response };
    },
  });
}

export function agentMoveDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: unknown,
  input: unknown,
  idempotencyKey: string,
  now: Date = new Date(),
  indexing: IndexingSource | null = null,
): Promise<AgentMoveDocResult> {
  return writeAgentMove(db, context, idempotencyKey, now, indexing, {
    span: SPAN_NAMES.docMove,
    feature: FEATURES.docs,
    operation: MOVE_DOC_OPERATION,
    normalize: () => normalizeAgentMoveDocInput(doc, input),
    storedSchema: AgentMoveDocResponse,
    tokenTargets: (tx, ctx, request, scope) => assertDocInScope(tx, ctx.workspaceId, rootOnly(scope), request.locator),
    locate: locateDocMove,
    apply: moveDocInTransaction,
    itemId: (located) => located.doc.id,
    respond: (_request, located, outcome) => AgentMoveDocResponse.parse({ id: located.doc.id, ref: located.doc.ref, location: outcome.after.location, changed: outcome.changed }),
  });
}
