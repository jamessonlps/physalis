import {
  notFound,
  TASK_CONTENT_COMMENTS_LATEST,
  TaskContentSummary,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { actors, agentSessions, checklistItems, checklists, comments, items, type Database } from '@physalis/db';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { COMMENT_COLUMNS, CommentRow, toComment } from './comments.ts';
import { loadFields } from './fields.ts';
import { fieldValuesFor } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import { assertTaskInReadScope, readTokenScope } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const ChecklistLine = z.object({ id: z.uuid(), title: z.string(), itemId: z.uuid().nullable(), text: z.string().nullable(), done: z.boolean().nullable() });
const CommentLine = CommentRow.extend({ total: z.int() });

export async function getTaskContentSummary(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskContentSummary> {
  const ctx = parseContext(context);
  const locator = parseTaskLocator(idOrRef);
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    const scope = await readTokenScope(tx, ctx);
    const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
    if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
    await assertTaskInReadScope(tx, ctx.workspaceId, scope, task.id);

    const lines = (
      await tx
        .select({ id: checklists.id, title: checklists.title, itemId: checklistItems.id, text: checklistItems.text, done: checklistItems.done })
        .from(checklists)
        .leftJoin(checklistItems, and(eq(checklistItems.workspaceId, checklists.workspaceId), eq(checklistItems.checklistId, checklists.id)))
        .where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.itemId, task.id)))
        .orderBy(asc(checklists.createdAt), asc(checklists.id), asc(checklistItems.position), asc(checklistItems.id))
    ).map((row) => ChecklistLine.parse(row));
    const byChecklist = new Map<string, { id: string; title: string; items: { id: string; text: string; done: boolean }[] }>();
    for (const line of lines) {
      const checklist = byChecklist.get(line.id) ?? { id: line.id, title: line.title, items: [] };
      if (line.itemId !== null) checklist.items.push({ id: line.itemId, text: z.string().parse(line.text), done: z.boolean().parse(line.done) });
      byChecklist.set(line.id, checklist);
    }

    const latest = (
      await tx
        .select({ ...COMMENT_COLUMNS, total: sql<number>`(count(*) over ())::int` })
        .from(comments)
        .innerJoin(actors, and(eq(actors.workspaceId, comments.workspaceId), eq(actors.id, comments.authorActorId)))
        .leftJoin(agentSessions, and(eq(agentSessions.workspaceId, comments.workspaceId), eq(agentSessions.id, comments.sessionId)))
        .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.itemId, task.id), isNull(comments.deletedAt)))
        .orderBy(desc(comments.createdAt), desc(comments.id))
        .limit(TASK_CONTENT_COMMENTS_LATEST)
    ).map((row) => CommentLine.parse(row));
    const values = (await fieldValuesFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? {};
    const fields = (await loadFields(tx, ctx.workspaceId))
      .filter((def) => def.listIds.includes(task.listId))
      .map((def) => ({ id: def.id, name: def.name, type: def.type, options: def.options.map(({ id, label }) => ({ id, label })), value: values[def.id] ?? null }));
    return TaskContentSummary.parse({
      checklists: [...byChecklist.values()],
      fields,
      comments: { total: latest[0]?.total ?? 0, latest: latest.map((row) => toComment(row)).reverse() },
    });
  });
}
