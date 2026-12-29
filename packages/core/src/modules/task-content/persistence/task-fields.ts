import {
  FieldId,
  FieldOptionId,
  FieldType,
  notFound,
  SET_FIELD_VALUE_OPERATION,
  SET_TASK_FIELDS_OPERATION,
  SetTaskFieldsResponse,
  TaskFieldsOutput,
  validation,
  type ExecutionContext,
  type ExecutionContextInput,
  type FieldValue,
  type FieldValueInput,
  type ListId,
  type SetTaskFieldsInput,
  type TaskOutput,
  type ValidationIssue,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, fieldDefs, fieldLists, fieldOptions, fieldValues, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { SetTaskFieldsResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { normalizeSetTaskFieldsInput, validateFieldValue, type FieldWrite } from '../domain/field-values.ts';
import { parseTaskLocator } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { fieldValuesFor, storedFieldValue } from '../../../shared/persistence/index.ts';
import { findTask } from '../../../shared/persistence/index.ts';
import type { ContentWriteOrigin } from './task-tags.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const LockedField = z.object({ id: FieldId, name: z.string(), type: FieldType });
const OptionRow = z.object({ id: FieldOptionId, fieldId: FieldId, label: z.string() });
const CurrentValueRow = z.object({
  fieldId: FieldId,
  valueText: z.string().nullable(),
  valueNumber: z.string().nullable(),
  valueDate: z.string().nullable(),
  optionId: z.string().nullable(),
});

export async function listTaskFields(db: Database, context: ExecutionContextInput, idOrRef: string): Promise<TaskFieldsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskFieldsList, spanAttributes(ctx, FEATURES.fields), async () => {
    const locator = parseTaskLocator(idOrRef);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const task = await findTask(tx, ctx.workspaceId, locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref));
      if (task === undefined || task.archivedAt !== null) throw new DomainFailure(notFound('task'));
      return TaskFieldsOutput.parse({ taskId: task.id, fields: (await fieldValuesFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? {} });
    });
  });
}

function valueColumns(write: Exclude<FieldWrite, { kind: 'clear' }>) {
  return {
    valueText: write.kind === 'text' ? write.value : null,
    valueNumber: write.kind === 'number' ? String(write.value) : null,
    valueDate: write.kind === 'date' ? write.value : null,
    optionId: write.kind === 'option' ? write.optionId : null,
  };
}

export function writtenValue(write: FieldWrite): FieldValue | null {
  if (write.kind === 'clear') return null;
  return write.kind === 'option' ? write.optionId : write.value;
}

export type RequestedFieldValue = { readonly fieldId: FieldId; readonly value: FieldValueInput };

export interface ResolvedFieldWrites {
  readonly issues: readonly ValidationIssue[];
  readonly writes: readonly { readonly fieldId: FieldId; readonly write: FieldWrite }[];
  readonly defs: ReadonlyMap<FieldId, z.infer<typeof LockedField>>;
  readonly options: readonly z.infer<typeof OptionRow>[];
}

export async function resolveFieldWrites<Change extends RequestedFieldValue>(
  tx: Transaction,
  workspaceId: WorkspaceId,
  listId: ListId,
  changes: readonly Change[],
  pathOf: (change: Change, index: number) => (string | number)[],
): Promise<ResolvedFieldWrites> {
  const requested = changes.map((change) => change.fieldId);
  const defs = (
    await tx
      .select({ id: fieldDefs.id, name: fieldDefs.name, type: fieldDefs.type })
      .from(fieldDefs)
      .where(and(eq(fieldDefs.workspaceId, workspaceId), inArray(fieldDefs.id, requested)))
      .orderBy(asc(fieldDefs.id))
      .for('key share')
  ).map((row) => LockedField.parse(row));
  const known = new Map(defs.map((def) => [def.id, def]));
  const active = new Set(
    (
      await tx
        .select({ fieldId: fieldLists.fieldId })
        .from(fieldLists)
        .where(and(eq(fieldLists.workspaceId, workspaceId), eq(fieldLists.listId, listId), inArray(fieldLists.fieldId, requested)))
    ).map((row) => row.fieldId),
  );
  const dropdownIds = defs.filter((def) => def.type === 'dropdown').map((def) => def.id);
  const options =
    dropdownIds.length === 0
      ? []
      : (
          await tx
            .select({ id: fieldOptions.id, fieldId: fieldOptions.fieldId, label: fieldOptions.label })
            .from(fieldOptions)
            .where(and(eq(fieldOptions.workspaceId, workspaceId), inArray(fieldOptions.fieldId, dropdownIds)))
        ).map((row) => OptionRow.parse(row));

  const issues: ValidationIssue[] = [];
  const writes: { fieldId: FieldId; write: FieldWrite }[] = [];
  changes.forEach((change, index) => {
    const def = known.get(change.fieldId);
    if (def === undefined) {
      issues.push({ path: [...pathOf(change, index), 'fieldId'], code: 'unknown_field' });
      return;
    }
    if (!active.has(def.id)) {
      issues.push({ path: [...pathOf(change, index), 'fieldId'], code: 'field_not_active' });
      return;
    }
    const optionIds = new Set(options.filter((option) => option.fieldId === def.id).map((option) => option.id));
    const verdict = validateFieldValue(def.type, change.value, optionIds);
    if (verdict.ok) writes.push({ fieldId: def.id, write: verdict.write });
    else issues.push({ path: [...pathOf(change, index), 'value'], code: verdict.code });
  });
  return { issues, writes, defs: known, options };
}

export interface AppliedFieldValue {
  readonly fieldId: FieldId;
  readonly before: FieldValue | null;
  readonly after: FieldValue | null;
}

export async function applyTaskFields(
  tx: Transaction,
  ctx: ExecutionContext,
  task: TaskOutput,
  changes: readonly RequestedFieldValue[],
  origin: ContentWriteOrigin,
  pathRoot = 'changes',
): Promise<AppliedFieldValue[]> {
  const resolved = await resolveFieldWrites(tx, ctx.workspaceId, task.listId, changes, (_change, index) => [pathRoot, index]);
  if (resolved.issues.length > 0) throw new DomainFailure(validation([...resolved.issues]));
  const requested = changes.map((change) => change.fieldId);
  const current = new Map(
    (
      await tx
        .select({
          fieldId: fieldValues.fieldId,
          valueText: fieldValues.valueText,
          valueNumber: fieldValues.valueNumber,
          valueDate: fieldValues.valueDate,
          optionId: fieldValues.optionId,
        })
        .from(fieldValues)
        .where(and(eq(fieldValues.workspaceId, ctx.workspaceId), eq(fieldValues.itemId, task.id), inArray(fieldValues.fieldId, requested)))
    ).map((row) => {
      const parsed = CurrentValueRow.parse(row);
      return [parsed.fieldId, storedFieldValue(parsed)] as const;
    }),
  );
  const labelOf = (optionId: FieldValue | null | undefined): string | null => resolved.options.find((option) => option.id === optionId)?.label ?? null;

  const base = { workspaceId: ctx.workspaceId, actorId: ctx.actorId, itemId: task.id, revision: origin.revision ?? null, traceId: origin.traceId, sessionId: origin.sessionId };
  const applied: AppliedFieldValue[] = [];
  for (const { fieldId, write } of resolved.writes) {
    const def = LockedField.parse(resolved.defs.get(fieldId));
    const was = current.get(fieldId) ?? null;
    const next = writtenValue(write);
    if (was === next) continue;
    if (write.kind === 'clear') {
      await tx
        .delete(fieldValues)
        .where(and(eq(fieldValues.workspaceId, ctx.workspaceId), eq(fieldValues.itemId, task.id), eq(fieldValues.fieldId, fieldId)));
    } else {
      const columns = valueColumns(write);
      await tx
        .insert(fieldValues)
        .values({ workspaceId: ctx.workspaceId, itemId: task.id, fieldId, fieldType: def.type, ...columns })
        .onConflictDoUpdate({
          target: [fieldValues.workspaceId, fieldValues.itemId, fieldValues.fieldId],
          set: { ...columns, updatedAt: sql`now()` },
        });
    }
    const payload = (value: FieldValue | null) =>
      def.type === 'dropdown'
        ? { fieldId, name: def.name, type: def.type, value: labelOf(value), optionId: value }
        : { fieldId, name: def.name, type: def.type, value };
    await tx.insert(activity).values({ ...base, operation: SET_FIELD_VALUE_OPERATION, before: payload(was), after: payload(next) });
    applied.push({ fieldId, before: was, after: next });
  }
  return applied;
}

export function setTaskFieldsOutcome(
  db: Database,
  context: ExecutionContextInput,
  taskId: string,
  input: SetTaskFieldsInput,
  idempotencyKey: string,
): Promise<SetTaskFieldsResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.taskFieldsSet,
      operation: SET_TASK_FIELDS_OPERATION,
      normalize: () => normalizeSetTaskFieldsInput(taskId, input),
      responseSchema: SetTaskFieldsResponse,
      run: async (tx, ctx, request, traceId) => {
        const task = await findTask(tx, ctx.workspaceId, eq(items.id, request.taskId), 'no key update');
        if (task === undefined) throw new DomainFailure(notFound('task'));
        if (task.archivedAt !== null) throw new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }]));
        await applyTaskFields(tx, ctx, task, request.changes, { traceId, sessionId: null });
        return SetTaskFieldsResponse.parse({ taskId: task.id, fields: (await fieldValuesFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? {} });
      },
    },
    FEATURES.fields,
  );
}
