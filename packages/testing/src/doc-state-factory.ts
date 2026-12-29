import { docs, type Database } from '@physalis/db';
import { and, eq } from 'drizzle-orm';

export interface DocStateInput {
  readonly workspaceId: string;
  readonly docItemId: string;
  readonly state: Uint8Array;
  readonly schemaVersion: number;
}

export async function writeDocState(db: Database, input: DocStateInput): Promise<void> {
  const updated = await db
    .update(docs)
    .set({ ydoc: Buffer.from(input.state), schemaVersion: input.schemaVersion })
    .where(and(eq(docs.workspaceId, input.workspaceId), eq(docs.itemId, input.docItemId)))
    .returning({ itemId: docs.itemId });
  if (updated.length === 0) throw new Error('the doc does not exist');
}
