import {
  CreateFieldResponse,
  DeleteFieldResponse,
  FieldDef,
  FieldId,
  FieldOptionId,
  ListFieldsOutput,
  notFound,
  UpdateFieldResponse,
  validation,
  type CreateFieldInput,
  type ExecutionContextInput,
  type FieldOption,
  type ListId,
  type UpdateFieldInput,
  type ValidationIssue,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, fieldDefs, fieldLists, fieldOptions, fieldValues, items, lists, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateFieldResult, DeleteFieldResult, UpdateFieldResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertOptionsForType,
  CREATE_FIELD_OPERATION,
  DELETE_FIELD_OPERATION,
  diffFieldOptions,
  normalizeCreateFieldInput,
  normalizeDeleteFieldInput,
  normalizeUpdateFieldInput,
  optionPosition,
  UPDATE_FIELD_OPERATION,
  unknownOptionIssues,
  type NormalizedFieldOption,
} from '../domain/fields.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { isNameTakenViolation } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { pruneFieldFromViews } from '../../hierarchy/index.ts';

export const FIELD_NAME_UNIQUE_INDEX = 'field_defs_name_unique_idx';

function nameTaken(): DomainFailure {
  return new DomainFailure(validation([{ path: ['name'], code: 'name_taken' }]));
}

export async function loadFields(tx: Transaction, workspaceId: WorkspaceId, ids?: readonly FieldId[]): Promise<FieldDef[]> {
  const onlyIds = ids === undefined ? [] : [inArray(fieldDefs.id, [...ids])];
  const defs = await tx
    .select({ id: fieldDefs.id, name: fieldDefs.name, type: fieldDefs.type })
    .from(fieldDefs)
    .where(and(eq(fieldDefs.workspaceId, workspaceId), ...onlyIds))
    .orderBy(asc(fieldDefs.createdAt), asc(fieldDefs.id));
  if (defs.length === 0) return [];
  const found = defs.map((def) => def.id);
  const options = await tx
    .select({ fieldId: fieldOptions.fieldId, id: fieldOptions.id, label: fieldOptions.label, color: fieldOptions.color })
    .from(fieldOptions)
    .where(and(eq(fieldOptions.workspaceId, workspaceId), inArray(fieldOptions.fieldId, found)))
    .orderBy(asc(fieldOptions.position), asc(fieldOptions.id));
  const active = await tx
    .select({ fieldId: fieldLists.fieldId, listId: fieldLists.listId })
    .from(fieldLists)
    .where(and(eq(fieldLists.workspaceId, workspaceId), inArray(fieldLists.fieldId, found)))
    .orderBy(asc(fieldLists.createdAt), asc(fieldLists.listId));
  return defs.map((def) =>
    FieldDef.parse({
      ...def,
      options: options.filter((option) => option.fieldId === def.id).map(({ id, label, color }) => ({ id, label, color })),
      listIds: active.filter((row) => row.fieldId === def.id).map((row) => row.listId),
    }),
  );
}

async function taskCounts(tx: Transaction, workspaceId: WorkspaceId): Promise<Map<string, number>> {
  const rows = await tx
    .select({ fieldId: fieldValues.fieldId, taskCount: sql<number>`(count(*))::int` })
    .from(fieldValues)
    .innerJoin(
      items,
      and(eq(items.workspaceId, fieldValues.workspaceId), eq(items.id, fieldValues.itemId), isNull(items.deletedAt), isNull(items.archivedAt)),
    )
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(eq(fieldValues.workspaceId, workspaceId))
    .groupBy(fieldValues.fieldId);
  return new Map(rows.map((row) => [row.fieldId, row.taskCount]));
}

async function assertListsKnown(tx: Transaction, workspaceId: WorkspaceId, listIds: readonly ListId[]): Promise<void> {
  if (listIds.length === 0) return;
  const rows = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, [...listIds])))
    .for('key share');
  const known = new Set(rows.map((row) => row.id));
  const issues = listIds.flatMap((id, index): ValidationIssue[] => (known.has(id) ? [] : [{ path: ['listIds', index], code: 'unknown_list' }]));
  if (issues.length > 0) throw new DomainFailure(validation(issues));
}

export async function listFields(db: Database, context: ExecutionContextInput): Promise<ListFieldsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.fieldList, spanAttributes(ctx, FEATURES.fields), async () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const defs = await loadFields(tx, ctx.workspaceId);
      const counts = await taskCounts(tx, ctx.workspaceId);
      return ListFieldsOutput.parse({ items: defs.map((def) => ({ ...def, taskCount: counts.get(def.id) ?? 0 })) });
    }),
  );
}

export function createFieldOutcome(
  db: Database,
  context: ExecutionContextInput,
  input: CreateFieldInput,
  idempotencyKey: string,
): Promise<CreateFieldResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.fieldCreate,
      operation: CREATE_FIELD_OPERATION,
      normalize: () => normalizeCreateFieldInput(input),
      responseSchema: CreateFieldResponse,
      run: async (tx, ctx, request, traceId) => {
        await assertListsKnown(tx, ctx.workspaceId, request.listIds);
        const [row] = await tx
          .insert(fieldDefs)
          .values({ workspaceId: ctx.workspaceId, name: request.name, type: request.type })
          .onConflictDoNothing()
          .returning({ id: fieldDefs.id });
        if (row === undefined) throw nameTaken();
        if (request.options.length > 0) {
          await tx.insert(fieldOptions).values(
            request.options.map((option, index) => ({
              workspaceId: ctx.workspaceId,
              fieldId: row.id,
              label: option.label,
              color: option.color,
              position: optionPosition(index),
            })),
          );
        }
        if (request.listIds.length > 0) {
          await tx.insert(fieldLists).values(request.listIds.map((listId) => ({ workspaceId: ctx.workspaceId, fieldId: row.id, listId })));
        }
        const [created] = await loadFields(tx, ctx.workspaceId, [FieldId.parse(row.id)]);
        const field = FieldDef.parse(created);
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: CREATE_FIELD_OPERATION,
          itemId: null,
          before: null,
          after: field,
          revision: null,
          traceId,
          sessionId: null,
        });
        return field;
      },
    },
    FEATURES.fields,
  );
}

function optionsOf(field: FieldDef): FieldOption[] {
  return field.options.map(({ id, label, color }) => ({ id, label, color }));
}

export function updateFieldOutcome(
  db: Database,
  context: ExecutionContextInput,
  fieldId: string,
  input: UpdateFieldInput,
  idempotencyKey: string,
): Promise<UpdateFieldResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.fieldUpdate,
      operation: UPDATE_FIELD_OPERATION,
      normalize: () => normalizeUpdateFieldInput(fieldId, input),
      responseSchema: UpdateFieldResponse,
      run: async (tx, ctx, request, traceId) => {
        const [locked] = await tx
          .select({ id: fieldDefs.id })
          .from(fieldDefs)
          .where(and(eq(fieldDefs.workspaceId, ctx.workspaceId), eq(fieldDefs.id, request.fieldId)))
          .for('update');
        if (locked === undefined) throw new DomainFailure(notFound('field'));
        const [loaded] = await loadFields(tx, ctx.workspaceId, [request.fieldId]);
        const current = FieldDef.parse(loaded);

        const name = request.name ?? current.name;
        const stored = await checkedStoredOptions(tx, ctx.workspaceId, current, request.options);
        if (request.listIds !== null) await assertListsKnown(tx, ctx.workspaceId, request.listIds);

        if (name !== current.name) {
          try {
            await tx
              .update(fieldDefs)
              .set({ name })
              .where(and(eq(fieldDefs.workspaceId, ctx.workspaceId), eq(fieldDefs.id, current.id)));
          } catch (error) {
            if (isNameTakenViolation(error, FIELD_NAME_UNIQUE_INDEX)) throw nameTaken();
            throw error;
          }
        }
        if (request.options !== null) await writeOptions(tx, ctx.workspaceId, current.id, stored, request.options);
        if (request.listIds !== null) await writeLists(tx, ctx.workspaceId, current, request.listIds);

        const [reloaded] = await loadFields(tx, ctx.workspaceId, [current.id]);
        const updated = FieldDef.parse(reloaded);
        const before: Record<string, unknown> = { id: current.id };
        const after: Record<string, unknown> = { id: current.id };
        if (updated.name !== current.name) {
          before['name'] = current.name;
          after['name'] = updated.name;
        }
        if (JSON.stringify(optionsOf(updated)) !== JSON.stringify(optionsOf(current))) {
          before['options'] = optionsOf(current);
          after['options'] = optionsOf(updated);
        }
        if (updated.listIds.length !== current.listIds.length || updated.listIds.some((id) => !current.listIds.includes(id))) {
          before['listIds'] = current.listIds;
          after['listIds'] = updated.listIds;
        }
        if (Object.keys(after).length > 1) {
          await tx.insert(activity).values({
            workspaceId: ctx.workspaceId,
            actorId: ctx.actorId,
            operation: UPDATE_FIELD_OPERATION,
            itemId: null,
            before,
            after,
            revision: null,
            traceId,
            sessionId: null,
          });
        }
        return updated;
      },
    },
    FEATURES.fields,
  );
}

async function storedOptions(tx: Transaction, workspaceId: WorkspaceId, fieldId: FieldId): Promise<StoredOption[]> {
  return tx
    .select({ id: fieldOptions.id, label: fieldOptions.label, color: fieldOptions.color, position: fieldOptions.position })
    .from(fieldOptions)
    .where(and(eq(fieldOptions.workspaceId, workspaceId), eq(fieldOptions.fieldId, fieldId)))
    .orderBy(asc(fieldOptions.position), asc(fieldOptions.id))
    .then((rows) => rows.map((row) => ({ ...row, id: FieldOptionId.parse(row.id) })));
}

async function checkedStoredOptions(tx: Transaction, workspaceId: WorkspaceId, current: FieldDef, options: readonly { readonly id: FieldOptionId | null }[] | null): Promise<StoredOption[]> {
  if (options === null) return [];
  assertOptionsForType(current.type, options);
  const stored = await storedOptions(tx, workspaceId, current.id);
  const unknown = unknownOptionIssues(stored, options);
  if (unknown.length > 0) throw new DomainFailure(validation(unknown));
  return stored;
}

type StoredOption = { id: FieldOptionId; label: string; color: FieldOption['color']; position: string };

async function writeOptions(
  tx: Transaction,
  workspaceId: WorkspaceId,
  fieldId: FieldId,
  stored: readonly StoredOption[],
  next: readonly NormalizedFieldOption[],
): Promise<void> {
  const diff = diffFieldOptions(stored, next);
  if (diff.removed.length > 0) {
    await tx
      .delete(fieldOptions)
      .where(and(eq(fieldOptions.workspaceId, workspaceId), eq(fieldOptions.fieldId, fieldId), inArray(fieldOptions.id, [...diff.removed])));
  }
  const wanted = new Map(next.flatMap((option, index) => (option.id === null ? [] : [[option.id, { ...option, position: optionPosition(index) }] as const])));
  for (const row of stored) {
    const target = wanted.get(row.id);
    if (target === undefined || (target.label === row.label && target.color === row.color && target.position === row.position)) continue;
    await tx
      .update(fieldOptions)
      .set({ label: target.label, color: target.color, position: target.position })
      .where(and(eq(fieldOptions.workspaceId, workspaceId), eq(fieldOptions.fieldId, fieldId), eq(fieldOptions.id, row.id)));
  }
  if (diff.added.length > 0) {
    await tx
      .insert(fieldOptions)
      .values(diff.added.map(({ index, option }) => ({ workspaceId, fieldId, label: option.label, color: option.color, position: optionPosition(index) })));
  }
}

async function writeLists(tx: Transaction, workspaceId: WorkspaceId, current: FieldDef, next: readonly ListId[]): Promise<void> {
  const wanted = new Set<string>(next);
  const removed = current.listIds.filter((id) => !wanted.has(id));
  if (removed.length > 0) {
    await tx
      .delete(fieldLists)
      .where(and(eq(fieldLists.workspaceId, workspaceId), eq(fieldLists.fieldId, current.id), inArray(fieldLists.listId, removed)));
  }
  const added = next.filter((id) => !current.listIds.includes(id));
  if (added.length > 0) await tx.insert(fieldLists).values(added.map((listId) => ({ workspaceId, fieldId: current.id, listId })));
}

export function deleteFieldOutcome(
  db: Database,
  context: ExecutionContextInput,
  fieldId: string,
  idempotencyKey: string,
): Promise<DeleteFieldResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.fieldDelete,
      operation: DELETE_FIELD_OPERATION,
      normalize: () => normalizeDeleteFieldInput(fieldId),
      responseSchema: DeleteFieldResponse,
      run: async (tx, ctx, request, traceId) => {
        const [locked] = await tx
          .select({ id: fieldDefs.id })
          .from(fieldDefs)
          .where(and(eq(fieldDefs.workspaceId, ctx.workspaceId), eq(fieldDefs.id, request.fieldId)))
          .for('update');
        if (locked === undefined) throw new DomainFailure(notFound('field'));
        const [loaded] = await loadFields(tx, ctx.workspaceId, [request.fieldId]);
        const current = FieldDef.parse(loaded);
        await pruneFieldFromViews(tx, ctx.workspaceId, current.id);
        await tx.delete(fieldDefs).where(and(eq(fieldDefs.workspaceId, ctx.workspaceId), eq(fieldDefs.id, current.id)));
        await tx.insert(activity).values({
          workspaceId: ctx.workspaceId,
          actorId: ctx.actorId,
          operation: DELETE_FIELD_OPERATION,
          itemId: null,
          before: current,
          after: null,
          revision: null,
          traceId,
          sessionId: null,
        });
        return DeleteFieldResponse.parse({ id: current.id });
      },
    },
    FEATURES.fields,
  );
}
