import type { ListId, WorkspaceId } from '@physalis/contracts';
import { refCounters } from '@physalis/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Transaction } from './transaction.ts';

export async function lockWorkspaceStructure(tx: Transaction, workspaceId: WorkspaceId): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`structure:${workspaceId}`}::text, 0))`);
}

export async function lockListPositions(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`positions:${workspaceId}:${listId}`}::text, 0))`);
}

export async function lockItemLinks(tx: Transaction, workspaceId: WorkspaceId, itemIds: readonly string[]): Promise<void> {
  for (const itemId of [...new Set(itemIds.map((id) => id.toLowerCase()))].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`links:${workspaceId}:${itemId}`}::text, 0))`);
  }
}

const Allocated = z.object({ nextNumber: z.int().min(2) });

export async function allocateRefNumber(tx: Transaction, workspaceId: WorkspaceId, prefix: string): Promise<number> {
  const rows = await tx
    .insert(refCounters)
    .values({ workspaceId, prefix, nextNumber: 2 })
    .onConflictDoUpdate({
      target: [refCounters.workspaceId, refCounters.prefix],
      set: { nextNumber: sql`${refCounters.nextNumber} + 1` },
    })
    .returning({ nextNumber: refCounters.nextNumber });
  return Allocated.parse(rows[0]).nextNumber - 1;
}
