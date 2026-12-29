import {
  ExpandContextOutput,
  notFound,
  type ExecutionContext,
  type ExpandContextInput,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { docs, items, tasks, type Database } from '@physalis/db';
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import {
  acceptLevel,
  candidateOf,
  candidatesOf,
  excerptOf,
  normalizeExpandContextInput,
  type AcceptedNeighbor,
  type ContextScope,
  type GraphNode,
} from '../domain/context-expansion.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, docInScope, readReaderScope, taskInScope, type Transaction } from '../../../shared/persistence/index.ts';
import { findGraphNode, neighborsOf } from './graph-reader.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

function contextNode(node: GraphNode) {
  return {
    id: node.id,
    ref: node.ref,
    kind: node.place.kind,
    title: node.title,
    excerpt: excerptOf(node.text),
    statusGroup: node.place.kind === 'task' ? node.statusGroup : null,
  };
}

export type ContextScopeSource = ContextScope | ((tx: Transaction, ctx: ExecutionContext) => Promise<ContextScope>);

export function readScopeContext(db: Database, workspaceId: WorkspaceId, scope: ReadScope): ContextScope {
  return {
    async visible(candidates) {
      const rows = await db
        .select({ id: items.id })
        .from(items)
        .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .leftJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(
          and(
            eq(items.workspaceId, workspaceId),
            inArray(
              items.id,
              candidates.map((candidate) => candidate.id),
            ),
            or(and(isNotNull(tasks.itemId), taskInScope(workspaceId, scope)), and(isNotNull(docs.itemId), docInScope(workspaceId, scope))),
          ),
        );
      return new Set(rows.map((row) => row.id));
    },
  };
}

export function readerContextScope(db: Database): (tx: Transaction, ctx: ExecutionContext) => Promise<ContextScope> {
  return async (tx, ctx) => readScopeContext(db, ctx.workspaceId, await readReaderScope(tx, ctx));
}

export async function expandContext(db: Database, context: ExecutionContextInput, input: ExpandContextInput, source: ContextScopeSource): Promise<ExpandContextOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.graphExpand, spanAttributes(ctx, FEATURES.brain), async (span) => {
    const request = normalizeExpandContextInput(input);
    const resource = request.ref.startsWith('DOC-') ? 'doc' : 'task';
    const scope = await inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      return typeof source === 'function' ? source(tx, ctx) : source;
    });
    const center = await findGraphNode(db, ctx.workspaceId, request.ref);
    if (center === null || !(await scope.visible([candidateOf(center)])).has(center.id)) throw new DomainFailure(notFound(resource));

    const seen = new Set([center.id]);
    const hidden = new Set<string>();
    const offered = new Set<string>();
    const accepted: AcceptedNeighbor[] = [];
    let origins = [{ id: center.id, ref: center.ref }];
    for (const depth of [1, 2] as const) {
      if (depth > request.depth || origins.length === 0) break;
      const edges = await neighborsOf(db, ctx.workspaceId, origins.map((origin) => origin.id), { relations: request.relations });
      const candidates = candidatesOf(edges, new Set([...seen, ...hidden]));
      const visible = candidates.length === 0 ? new Set<string>() : await scope.visible(candidates);
      for (const candidate of candidates) if (!visible.has(candidate.id)) hidden.add(candidate.id);
      const level = acceptLevel({ depth, origins, edges, visible, seen, limit: request.limit, accepted: accepted.length });
      for (const neighbor of level.accepted) {
        seen.add(neighbor.node.id);
        accepted.push(neighbor);
      }
      for (const id of level.offered) offered.add(id);
      origins = level.accepted.map((neighbor) => ({ id: neighbor.node.id, ref: neighbor.node.ref }));
    }

    const neighbors = accepted.map((neighbor) => ({
      node: contextNode(neighbor.node),
      depth: neighbor.depth,
      from: neighbor.fromRef,
      relation: neighbor.relation,
      category: neighbor.category,
    }));
    span.setAttribute(ATTRIBUTES.graphDepth, request.depth);
    span.setAttribute(ATTRIBUTES.graphNodeCount, accepted.length);
    span.setAttribute(ATTRIBUTES.graphDroppedCount, hidden.size);
    return ExpandContextOutput.parse({ center: contextNode(center), neighbors, omitted: offered.size - accepted.length });
  });
}
