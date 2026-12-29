import { DEFAULT_LOCALE, Locale, type ExecutionContext } from '@physalis/contracts';
import { actors, connections, users, type Database } from '@physalis/db';
import { and, eq } from 'drizzle-orm';
import type { Transaction } from './transaction.ts';

export async function writerLocale(tx: Database | Transaction, ctx: Pick<ExecutionContext, 'workspaceId' | 'actorId' | 'tokenId'>): Promise<Locale> {
  const [row] =
    ctx.tokenId === undefined
      ? await tx
          .select({ locale: users.locale })
          .from(actors)
          .innerJoin(users, eq(users.id, actors.userId))
          .where(and(eq(actors.workspaceId, ctx.workspaceId), eq(actors.id, ctx.actorId)))
      : await tx
          .select({ locale: users.locale })
          .from(connections)
          .innerJoin(users, eq(users.id, connections.createdByUserId))
          .where(and(eq(connections.workspaceId, ctx.workspaceId), eq(connections.id, ctx.tokenId)));
  return row === undefined ? DEFAULT_LOCALE : Locale.parse(row.locale);
}
