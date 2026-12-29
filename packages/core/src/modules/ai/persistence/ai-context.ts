import {
  AI_CONTEXT_CHECKLIST_ITEMS,
  AI_CONTEXT_COMMENTS,
  AI_CONTEXT_FIELDS,
  AI_CONTEXT_PEOPLE,
  AI_CONTEXT_STATUSES,
  AI_CONTEXT_SUBTASKS,
  AI_CONTEXT_TAGS,
  AiListContext,
  AiTaskContext,
  notFound,
  validation,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { actors, checklistItems, checklists, comments, fieldDefs, fieldLists, fieldOptions, items, lists, spaces, statuses, tags, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { limitListContext, limitTaskContext } from '../domain/ai-actions.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export type AiTaskPurpose = 'description' | 'subtasks';

const TOTAL = sql<string>`count(*) over ()`;

const toCount = (rows: readonly { readonly total: string }[]): number => (rows[0] === undefined ? 0 : Number(rows[0].total));

async function taskLines(tx: Transaction, workspaceId: string, taskId: string) {
  const subtasks = await tx
    .select({ title: items.title, total: TOTAL })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.parentTaskId, taskId), isNull(items.deletedAt), isNull(items.archivedAt)))
    .orderBy(asc(tasks.position), asc(items.id))
    .limit(AI_CONTEXT_SUBTASKS);
  const checklist = await tx
    .select({ text: checklistItems.text, total: TOTAL })
    .from(checklistItems)
    .innerJoin(checklists, and(eq(checklists.workspaceId, checklistItems.workspaceId), eq(checklists.id, checklistItems.checklistId)))
    .where(and(eq(checklists.workspaceId, workspaceId), eq(checklists.itemId, taskId)))
    .orderBy(asc(checklists.createdAt), asc(checklists.id), asc(checklistItems.position), asc(checklistItems.id))
    .limit(AI_CONTEXT_CHECKLIST_ITEMS);
  const recent = await tx
    .select({ body: comments.bodyMd, total: TOTAL })
    .from(comments)
    .where(and(eq(comments.workspaceId, workspaceId), eq(comments.itemId, taskId), isNull(comments.deletedAt)))
    .orderBy(desc(comments.createdAt), desc(comments.id))
    .limit(AI_CONTEXT_COMMENTS);
  return {
    subtasks: subtasks.map((row) => row.title),
    checklist: checklist.map((row) => row.text),
    comments: recent.map((row) => row.body).reverse(),
    counts: { subtasks: toCount(subtasks), checklist: toCount(checklist), comments: toCount(recent) },
  };
}

export async function getTaskAiContext(db: Database, context: ExecutionContextInput, task: string, purpose: AiTaskPurpose): Promise<AiTaskContext> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiContextTask, spanAttributes(ctx, FEATURES.ai), async () => {
    const locator = parseTaskLocator(task);
    const parent = alias(items, 'ai_context_parent_items');
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const [row] = await tx
        .select({
          id: items.id,
          title: items.title,
          taskType: tasks.taskType,
          description: tasks.descriptionMd,
          parentTaskId: tasks.parentTaskId,
          parentTitle: parent.title,
          spaceId: lists.spaceId,
          aiPolicy: spaces.aiPolicy,
        })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
        .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
        .leftJoin(parent, and(eq(parent.workspaceId, tasks.workspaceId), eq(parent.id, tasks.parentTaskId)))
        .where(
          and(
            eq(items.workspaceId, ctx.workspaceId),
            isNull(items.deletedAt),
            isNull(items.archivedAt),
            locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
          ),
        );
      if (row === undefined) throw new DomainFailure(notFound('task'));
      if (purpose === 'subtasks' && row.parentTaskId !== null) throw new DomainFailure(validation([{ path: ['path', 'task'], code: 'task_is_subtask' }]));
      const lines = await taskLines(tx, ctx.workspaceId, row.id);
      return AiTaskContext.parse(
        limitTaskContext({
          spaceId: row.spaceId,
          localOnly: row.aiPolicy === 'local_only',
          title: row.title,
          taskType: row.taskType,
          description: row.description,
          parentTitle: row.parentTitle,
          ...lines,
        }),
      );
    });
  });
}

async function listFields(tx: Transaction, workspaceId: string, listId: string) {
  const defs = await tx
    .select({ id: fieldDefs.id, name: fieldDefs.name, type: fieldDefs.type })
    .from(fieldLists)
    .innerJoin(fieldDefs, and(eq(fieldDefs.workspaceId, fieldLists.workspaceId), eq(fieldDefs.id, fieldLists.fieldId)))
    .where(and(eq(fieldLists.workspaceId, workspaceId), eq(fieldLists.listId, listId)))
    .orderBy(asc(fieldLists.createdAt), asc(fieldDefs.id))
    .limit(AI_CONTEXT_FIELDS);
  const options =
    defs.length === 0
      ? []
      : await tx
          .select({ fieldId: fieldOptions.fieldId, id: fieldOptions.id, label: fieldOptions.label })
          .from(fieldOptions)
          .where(and(eq(fieldOptions.workspaceId, workspaceId), inArray(fieldOptions.fieldId, defs.map((def) => def.id))))
          .orderBy(asc(fieldOptions.position), asc(fieldOptions.id));
  return defs.map((def) => ({
    id: def.id,
    name: def.name,
    type: def.type,
    options: options.filter((option) => option.fieldId === def.id).map((option) => ({ id: option.id, label: option.label })),
  }));
}

export async function getListAiContext(db: Database, context: ExecutionContextInput, listId: string): Promise<AiListContext> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.aiContextList, spanAttributes(ctx, FEATURES.ai), async () =>
    inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      if (!z.uuid().safeParse(listId).success) throw new DomainFailure(notFound('list'));
      const [list] = await tx
        .select({ id: lists.id, spaceId: lists.spaceId, aiPolicy: spaces.aiPolicy })
        .from(lists)
        .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
        .where(and(eq(lists.workspaceId, ctx.workspaceId), eq(lists.id, listId), isNull(lists.archivedAt)));
      if (list === undefined) throw new DomainFailure(notFound('list'));
      const fields = await listFields(tx, ctx.workspaceId, list.id);
      const listStatuses = await tx
        .select({ id: statuses.id, name: statuses.name, group: statuses.group })
        .from(statuses)
        .where(and(eq(statuses.workspaceId, ctx.workspaceId), eq(statuses.listId, list.id)))
        .orderBy(asc(statuses.group), asc(statuses.position), asc(statuses.id))
        .limit(AI_CONTEXT_STATUSES);
      const people = await tx
        .select({ id: actors.id, kind: actors.kind, name: actors.name })
        .from(actors)
        .where(eq(actors.workspaceId, ctx.workspaceId))
        .orderBy(asc(actors.kind), asc(actors.name), asc(actors.id))
        .limit(AI_CONTEXT_PEOPLE);
      const listTags = await tx
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(eq(tags.workspaceId, ctx.workspaceId))
        .orderBy(sql`lower(${tags.name})`, asc(tags.id))
        .limit(AI_CONTEXT_TAGS);
      return AiListContext.parse(
        limitListContext({
          spaceId: list.spaceId,
          localOnly: list.aiPolicy === 'local_only',
          fields,
          statuses: listStatuses,
          people: people.map((actor) => ({ ...actor, isSelf: actor.id === ctx.actorId })),
          tags: listTags,
        }),
      );
    }),
  );
}
