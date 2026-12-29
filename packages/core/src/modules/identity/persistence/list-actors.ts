import { ListActorsOutput, type ExecutionContextInput } from '@physalis/contracts';
import { actors, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { asc, eq } from 'drizzle-orm';
import { parseContext } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

export async function listActors(db: Database, context: ExecutionContextInput): Promise<ListActorsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.actorsList, spanAttributes(ctx, FEATURES.actors), async () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const rows = await tx
        .select({ id: actors.id, kind: actors.kind, name: actors.name })
        .from(actors)
        .where(eq(actors.workspaceId, ctx.workspaceId))
        .orderBy(asc(actors.kind), asc(actors.name), asc(actors.id));
      return ListActorsOutput.parse({ items: rows });
    }),
  );
}
