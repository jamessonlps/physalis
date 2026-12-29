import { EVENTS_CHANNEL } from '@physalis/contracts';
import { sql } from 'drizzle-orm';
import { githubChangePayload, linksChangePayload } from '../domain/change-feed.ts';
import type { Transaction } from './transaction.ts';

export async function notifyLinksChanged(tx: Transaction, workspaceId: string, itemId: string): Promise<void> {
  await tx.execute(sql`select pg_notify(${EVENTS_CHANNEL}, ${linksChangePayload(workspaceId, itemId)})`);
}

export async function notifyGithubChanged(tx: Transaction, workspaceId: string, id: string): Promise<void> {
  await tx.execute(sql`select pg_notify(${EVENTS_CHANNEL}, ${githubChangePayload(workspaceId, id)})`);
}
