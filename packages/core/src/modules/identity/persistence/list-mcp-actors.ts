import { McpActor, type ExecutionContextInput } from '@physalis/contracts';
import { actors, type Database } from '@physalis/db';
import { asc, eq, sql } from 'drizzle-orm';
import { parseContext } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, inTransaction } from '../../../shared/persistence/index.ts';

export async function listMcpActors(db: Database, context: ExecutionContextInput): Promise<McpActor[]> {
  const ctx = parseContext(context);
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    const rows = await tx
      .select({
        id: actors.id,
        name: actors.name,
        kind: sql<string>`case when ${actors.kind} = 'user' then 'person' when ${actors.systemKey} is null then 'agent' else 'system' end`,
      })
      .from(actors)
      .where(eq(actors.workspaceId, ctx.workspaceId))
      .orderBy(sql`case when ${actors.kind} = 'user' then 0 when ${actors.systemKey} is null then 1 else 2 end`, asc(actors.name), asc(actors.id));
    return McpActor.array().parse(rows);
  });
}
