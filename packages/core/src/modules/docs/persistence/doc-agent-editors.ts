import { AGENT_EDITING_WINDOW_SECONDS, DocAgentEditor, type WorkspaceId } from '@physalis/contracts';
import { actors, docOperations } from '@physalis/db';
import { and, asc, eq, inArray, isNull, min, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Transaction } from '../../../shared/persistence/index.ts';

const EditorRow = z.object({ docItemId: z.uuid(), actorId: z.uuid(), since: z.date() });

export async function agentEditorsFor(
  tx: Transaction,
  workspaceId: WorkspaceId,
  docIds: readonly string[],
): Promise<Map<string, DocAgentEditor[]>> {
  const since = min(docOperations.createdAt);
  const rows = await tx
    .select({ docItemId: docOperations.docItemId, actorId: docOperations.actorId, since })
    .from(docOperations)
    .innerJoin(actors, and(eq(actors.workspaceId, docOperations.workspaceId), eq(actors.id, docOperations.actorId), eq(actors.kind, 'agent')))
    .where(
      and(
        eq(docOperations.workspaceId, workspaceId),
        inArray(docOperations.docItemId, [...docIds]),
        isNull(docOperations.errorCode),
        or(
          isNull(docOperations.appliedAt),
          sql`${docOperations.appliedAt} > now() - make_interval(secs => ${AGENT_EDITING_WINDOW_SECONDS})`,
        ),
      ),
    )
    .groupBy(docOperations.docItemId, docOperations.actorId)
    .orderBy(asc(since), asc(docOperations.actorId));
  const editors = new Map<string, DocAgentEditor[]>();
  for (const row of rows.map((entry) => EditorRow.parse(entry))) {
    const editor = DocAgentEditor.parse({ actorId: row.actorId, since: row.since.toISOString() });
    editors.set(row.docItemId, [...(editors.get(row.docItemId) ?? []), editor]);
  }
  return editors;
}
