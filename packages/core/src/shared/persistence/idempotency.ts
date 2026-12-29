import { conflict, type ActorId, type WorkspaceId } from '@physalis/contracts';
import { idempotencyKeys } from '@physalis/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure } from '../domain/errors.ts';
import type { Transaction } from './transaction.ts';

export interface IdempotencyScope {
  readonly workspaceId: WorkspaceId;
  readonly actorId: ActorId;
  readonly operation: string;
  readonly key: string;
}

export type IdempotencyClaim<Response> = { readonly kind: 'claimed' } | { readonly kind: 'replay'; readonly response: Response };

function matchesScope(scope: IdempotencyScope) {
  return and(
    eq(idempotencyKeys.workspaceId, scope.workspaceId),
    eq(idempotencyKeys.actorId, scope.actorId),
    eq(idempotencyKeys.operation, scope.operation),
    eq(idempotencyKeys.key, scope.key),
  );
}

export async function claimIdempotencyKey<Response>(
  tx: Transaction,
  scope: IdempotencyScope,
  requestHash: string,
  responseSchema: z.ZodType<Response>,
): Promise<IdempotencyClaim<Response>> {
  const inserted = await tx
    .insert(idempotencyKeys)
    .values({ ...scope, requestHash, response: {} })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeys.key });
  if (inserted.length > 0) return { kind: 'claimed' };
  const rows = await tx
    .select({ requestHash: idempotencyKeys.requestHash, response: idempotencyKeys.response })
    .from(idempotencyKeys)
    .where(matchesScope(scope));
  const stored = z.object({ requestHash: z.string(), response: responseSchema }).parse(rows[0]);
  if (stored.requestHash !== requestHash) throw new DomainFailure(conflict('idempotency'));
  return { kind: 'replay', response: stored.response };
}

export async function storeResponse(tx: Transaction, scope: IdempotencyScope, response: unknown): Promise<void> {
  await tx.update(idempotencyKeys).set({ response }).where(matchesScope(scope));
}
