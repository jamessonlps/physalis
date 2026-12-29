import { type ExecutionContext, type ExecutionContextInput, type UserId } from '@physalis/contracts';
import { type Database } from '@physalis/db';
import type { SpanName } from '@physalis/telemetry';
import type { z } from 'zod';
import type { CanonicalValue } from '../domain/request-hash.ts';
import { FEATURES } from './spans.ts';
import type { Transaction } from './transaction.ts';
import { executeIdempotentWrite, prepareNothing } from './write-pipeline.ts';

interface AdminSpan {
  setAttribute(key: string, value: string): unknown;
}

export interface AdminDone<Stored, Fresh> {
  readonly stored: Stored;
  readonly fresh: Fresh;
  readonly before: CanonicalValue | null;
  readonly after: CanonicalValue;
}

export interface AdminWrite<Normalized, Stored, Fresh> {
  readonly span: SpanName;
  readonly feature?: (typeof FEATURES)[keyof typeof FEATURES];
  readonly operation: string;
  readonly storedSchema: z.ZodType<Stored>;
  readonly normalize: (input: unknown) => Normalized;
  readonly hash: (normalized: Normalized) => CanonicalValue;
  readonly run: (tx: Transaction, ctx: ExecutionContext, userId: UserId, normalized: Normalized, span: AdminSpan) => Promise<AdminDone<Stored, Fresh>>;
}

export type AdminOutcome<Stored, Fresh> =
  | { readonly replayed: true; readonly stored: Stored }
  | { readonly replayed: false; readonly fresh: Fresh };

export async function writeAdmin<Normalized, Stored, Fresh>(
  db: Database,
  context: ExecutionContextInput,
  input: unknown,
  idempotencyKey: string,
  write: AdminWrite<Normalized, Stored, Fresh>,
): Promise<AdminOutcome<Stored, Fresh>> {
  const outcome = await executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'user',
    span: write.span,
    feature: write.feature ?? FEATURES.agents,
    operation: write.operation,
    normalize: () => write.normalize(input),
    hash: write.hash,
    storedSchema: write.storedSchema,
    prepare: () => prepareNothing(),
    run: async ({ tx, ctx, userId, request, span, recordActivity }) => {
      const done = await write.run(tx, ctx, userId, request, span);
      await recordActivity({
        operation: write.operation,
        itemId: null,
        before: done.before,
        after: done.after,
        revision: null,
        sessionId: null,
      });
      return { stored: done.stored, fresh: done.fresh };
    },
  });
  return outcome.replayed ? { replayed: true, stored: outcome.response } : { replayed: false, fresh: outcome.response };
}
