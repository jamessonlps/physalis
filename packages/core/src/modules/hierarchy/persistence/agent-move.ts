import { conflict, type ExecutionContext, type ExecutionContextInput, type WorkspaceId } from '@physalis/contracts';
import { spaces, type Database } from '@physalis/db';
import type { SpanName } from '@physalis/telemetry';
import { and, eq, inArray } from 'drizzle-orm';
import type { z } from 'zod';
import { DomainFailure, SCOPE_OF_WRITE } from '../../../shared/domain/index.ts';
import {
  assertAgentDestination,
  executeIdempotentWrite,
  FEATURES,
  resolveIndexingQueue,
  type IndexingSource,
  type TokenTargets,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import { agentMoveHash, moveActivity, type MoveSnapshot } from '../domain/move-structure.ts';
import type { MoveChains, StructureMoveOutcome, StructureMoveWriter } from './move-support.ts';

export interface AgentMoveWrite<Request extends MoveSnapshot, Located extends { readonly chains: MoveChains }, Snapshot extends MoveSnapshot, Response> {
  readonly span: SpanName;
  readonly feature: typeof FEATURES.structure | typeof FEATURES.docs;
  readonly operation: string;
  readonly normalize: () => Request;
  readonly storedSchema: z.ZodType<Response>;
  readonly tokenTargets: TokenTargets<Request>;
  readonly locate: (tx: Transaction, ctx: ExecutionContext, request: Request) => Promise<Located>;
  readonly guard?: (tx: Transaction, ctx: ExecutionContext, request: Request) => Promise<void>;
  readonly apply: (tx: Transaction, writer: StructureMoveWriter, located: Located) => Promise<StructureMoveOutcome<Snapshot>>;
  readonly itemId: (located: Located) => string | null;
  readonly respond: (request: Request, located: Located, outcome: StructureMoveOutcome<Snapshot>) => Response;
}

export function writeAgentMove<Request extends MoveSnapshot, Located extends { readonly chains: MoveChains }, Snapshot extends MoveSnapshot, Response>(
  db: Database,
  context: ExecutionContextInput,
  idempotencyKey: string,
  now: Date,
  indexing: IndexingSource | null,
  write: AgentMoveWrite<Request, Located, Snapshot, Response>,
): Promise<{ response: Response; replayed: boolean }> {
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'agent',
    scopes: SCOPE_OF_WRITE.move_folder,
    now,
    tokenTargets: write.tokenTargets,
    span: write.span,
    feature: write.feature,
    operation: write.operation,
    normalize: write.normalize,
    hash: (request) => agentMoveHash(request),
    storedSchema: write.storedSchema,
    prepare: () => resolveIndexingQueue(indexing),
    run: async ({ tx, ctx, request, traceId, gate, prepared, recordActivity }) => {
      const agent = await gate.authorize();
      const located = await write.locate(tx, ctx, request);
      await assertAgentDestination(tx, agent.write, [located.chains.origin, located.chains.destination]);
      await write.guard?.(tx, ctx, request);
      const outcome = await write.apply(tx, { ctx, traceId, indexing: prepared }, located);
      if (outcome.changed) {
        const sessionId = await agent.charge(() => Promise.resolve(located.chains.destination));
        await recordActivity({ ...moveActivity(write.operation, write.itemId(located), outcome), sessionId });
      }
      const response = write.respond(request, located, outcome);
      return { stored: response, fresh: response };
    },
  });
}

export async function hasLocalOnlySpace(tx: Transaction, workspaceId: WorkspaceId, spaceIds: readonly (string | null)[]): Promise<boolean> {
  const ids = spaceIds.filter((id) => id !== null);
  if (ids.length === 0) return false;
  const rows = await tx
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, ids), eq(spaces.aiPolicy, 'local_only')))
    .limit(1);
  return rows.length > 0;
}

export async function assertNoLocalOnlyNeighbor(tx: Transaction, workspaceId: WorkspaceId, spaceIds: readonly (string | null)[]): Promise<void> {
  if (await hasLocalOnlySpace(tx, workspaceId, spaceIds)) throw new DomainFailure(conflict('order'));
}
