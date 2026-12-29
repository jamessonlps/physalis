import { docOperations, type Database } from '@physalis/db';
import { randomUUID } from 'node:crypto';

export type DocOperationRowInput = Pick<typeof docOperations.$inferInsert, 'workspaceId' | 'docItemId' | 'actorId'> &
  Partial<Omit<typeof docOperations.$inferInsert, 'workspaceId' | 'docItemId' | 'actorId'>>;

export async function insertDocOperationRow(db: Database, input: DocOperationRowInput): Promise<typeof docOperations.$inferSelect> {
  const [row] = await db
    .insert(docOperations)
    .values({ kind: 'append', key: `op-${randomUUID()}`, contentMd: 'Paragraph from the agent.', ...input })
    .returning();
  if (row === undefined) throw new Error('the operation was not stored');
  return row;
}
