import { FILTER_FIELD_PREFIX, validation, type FieldType, type FilterOperator, type FilterValue, type ValidationIssue, type WorkspaceId } from '@physalis/contracts';
import { fieldDefs, fieldLists, fieldValues, itemTags, items, links, statuses, tasks } from '@physalis/db';
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { alias, QueryBuilder } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { fieldTypeOperators, type CanonicalCondition, type CanonicalNode, type NormalizedListFilter } from '../../../shared/domain/index.ts';
import { escapeLike } from '../../../shared/domain/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const FieldDefRow = z.object({ id: z.uuid(), type: z.enum(['text', 'number', 'date', 'dropdown']) });

async function fieldTypesFor(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[]): Promise<Map<string, FieldType>> {
  const rows = await tx
    .select({ id: fieldDefs.id, type: fieldDefs.type })
    .from(fieldDefs)
    .where(and(eq(fieldDefs.workspaceId, workspaceId), inArray(fieldDefs.id, [...new Set(ids)])));
  return new Map(rows.map((row) => FieldDefRow.parse(row)).map((row) => [row.id, row.type]));
}

async function resolveFieldTypes(tx: Transaction, workspaceId: WorkspaceId, filter: NormalizedListFilter): Promise<Map<string, FieldType>> {
  if (filter.fieldChecks.length === 0) return new Map();
  const types = await fieldTypesFor(
    tx,
    workspaceId,
    filter.fieldChecks.map((check) => check.fieldId),
  );
  const issues = filter.fieldChecks.flatMap((check): ValidationIssue[] => {
    const type = types.get(check.fieldId);
    const refused = type !== undefined && !fieldTypeOperators(type).includes(check.operator);
    return refused ? [{ path: [...check.path], code: 'invalid_operator' }] : [];
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return types;
}

function reduceText(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

const Ids = z.array(z.string());

const idsOf = (value: FilterValue): string[] => Ids.parse(value);
const textOf = (value: FilterValue): string => z.string().parse(value);
const numberOf = (value: FilterValue): number => z.number().parse(value);

const not = (query: SQL): SQL => sql`not (${query})`;
const exists = (query: SQLWrapper): SQL => sql`exists (${query})`;
const selection = (column: SQLWrapper, negated: boolean, values: string[]): SQL => (negated ? notInArray(column, values) : inArray(column, values));

function comparison(operator: FilterOperator): SQL {
  if (operator === 'before' || operator === 'lt') return sql`<`;
  if (operator === 'after' || operator === 'gt') return sql`>`;
  return sql`=`;
}

function textMatch(column: SQLWrapper, operator: FilterOperator, value: FilterValue): SQL {
  const needle = reduceText(textOf(value));
  const reduced = sql`public.unaccent(lower(${column}))`;
  if (operator === 'equals') return sql`${reduced} = ${needle}::text`;
  return sql`${reduced} like '%' || ${escapeLike(needle)}::text || '%' escape '\\'`;
}

function hasTag(tagIds: string[] | null): SQL {
  return exists(
    sql`select 1 from ${itemTags} where ${itemTags.workspaceId} = ${items.workspaceId} and ${itemTags.itemId} = ${items.id}${
      tagIds === null ? sql`` : sql` and ${inArray(itemTags.tagId, tagIds)}`
    }`,
  );
}

function isBlocked(): SQL {
  const blocker = alias(items, 'filter_blocker_items');
  const blockerTask = alias(tasks, 'filter_blocker_tasks');
  const blockerStatus = alias(statuses, 'filter_blocker_statuses');
  return exists(
    new QueryBuilder()
      .select({ one: sql`1` })
      .from(links)
      .innerJoin(blocker, and(eq(blocker.workspaceId, links.workspaceId), eq(blocker.id, links.fromItemId)))
      .innerJoin(blockerTask, and(eq(blockerTask.workspaceId, blocker.workspaceId), eq(blockerTask.itemId, blocker.id)))
      .innerJoin(blockerStatus, and(eq(blockerStatus.workspaceId, blockerTask.workspaceId), eq(blockerStatus.id, blockerTask.statusId)))
      .where(
        and(
          eq(links.workspaceId, items.workspaceId),
          eq(links.toItemId, items.id),
          eq(links.category, 'manual'),
          eq(links.kind, 'blocks'),
          isNull(blocker.deletedAt),
          isNull(blocker.archivedAt),
          ne(blockerStatus.group, 'closed'),
        ),
      ),
  );
}

function nullable(column: SQLWrapper, operator: FilterOperator, parameter: () => SQL): SQL {
  if (operator === 'empty') return isNull(column);
  if (operator === 'not-empty') return isNotNull(column);
  return sql`${column} ${comparison(operator)} ${parameter()}`;
}

function nativeCondition(condition: CanonicalCondition, today: string | null): SQL {
  const { operator, value } = condition;
  const negated = operator === 'not-in';
  switch (condition.field) {
    case 'status':
      return selection(tasks.statusId, negated, idsOf(value));
    case 'status-group':
      return selection(
        sql`${statuses.group}::text`,
        negated,
        idsOf(value).map((group) => group.replace('-', '_')),
      );
    case 'priority':
      return selection(sql`coalesce(${tasks.priority}::text, 'none')`, negated, idsOf(value));
    case 'type':
      return selection(sql`${tasks.taskType}::text`, negated, idsOf(value));
    case 'assignee':
      if (operator === 'empty') return isNull(tasks.assigneeActorId);
      if (operator === 'not-empty') return isNotNull(tasks.assigneeActorId);
      return negated
        ? sql`(${isNull(tasks.assigneeActorId)} or ${notInArray(tasks.assigneeActorId, idsOf(value))})`
        : inArray(tasks.assigneeActorId, idsOf(value));
    case 'tag':
      if (operator === 'empty') return not(hasTag(null));
      if (operator === 'not-empty') return hasTag(null);
      return negated ? not(hasTag(idsOf(value))) : hasTag(idsOf(value));
    case 'due':
      if (operator === 'overdue') return sql`(${tasks.dueDate} < ${today}::date and ${statuses.group} <> 'closed')`;
      return nullable(tasks.dueDate, operator, () => sql`${textOf(value)}::date`);
    case 'start':
      return nullable(tasks.startDate, operator, () => sql`${textOf(value)}::date`);
    case 'estimate':
      return nullable(tasks.estimateMinutes, operator, () => sql`${numberOf(value)}::numeric`);
    case 'title':
      return operator === 'not-contains' ? not(textMatch(items.title, 'contains', value)) : textMatch(items.title, operator, value);
    case 'blocked':
    default:
      return operator === 'yes' ? isBlocked() : not(isBlocked());
  }
}

function fieldCondition(condition: CanonicalCondition, fieldId: string, type: FieldType): SQL {
  const { operator, value } = condition;
  const present = (match: SQL | null): SQL =>
    exists(sql`select 1 from ${fieldValues}
      inner join ${fieldLists} on ${fieldLists.workspaceId} = ${fieldValues.workspaceId} and ${fieldLists.fieldId} = ${fieldValues.fieldId} and ${fieldLists.listId} = ${tasks.listId}
      where ${fieldValues.workspaceId} = ${items.workspaceId} and ${fieldValues.itemId} = ${items.id} and ${fieldValues.fieldId} = ${fieldId}${
        match === null ? sql`` : sql` and ${match}`
      }`);
  if (operator === 'empty') return not(present(null));
  if (operator === 'not-empty') return present(null);
  switch (type) {
    case 'dropdown': {
      const match = present(inArray(fieldValues.optionId, idsOf(value)));
      return operator === 'not-in' ? not(match) : match;
    }
    case 'text': {
      const match = present(textMatch(fieldValues.valueText, operator === 'not-contains' ? 'contains' : operator, value));
      return operator === 'not-contains' ? not(match) : match;
    }
    case 'number':
      return present(sql`${fieldValues.valueNumber} ${comparison(operator)} ${numberOf(value)}::numeric`);
    case 'date':
      return present(sql`${fieldValues.valueDate} ${comparison(operator)} ${textOf(value)}::date`);
  }
}

interface Compile {
  readonly types: ReadonlyMap<string, FieldType>;
  readonly today: string | null;
}

function compileNode(node: CanonicalNode, context: Compile): SQL | undefined {
  if (node.kind === 'group') {
    const parts = node.children.flatMap((child) => compileNode(child, context) ?? []);
    if (parts.length === 0) return undefined;
    return sql`(${sql.join(parts, node.combinator === 'and' ? sql` and ` : sql` or `)})`;
  }
  if (!node.field.startsWith(FILTER_FIELD_PREFIX)) return sql`coalesce(${nativeCondition(node, context.today)}, false)`;
  const fieldId = node.field.slice(FILTER_FIELD_PREFIX.length);
  const type = context.types.get(fieldId);
  return type === undefined ? undefined : sql`coalesce(${fieldCondition(node, fieldId, type)}, false)`;
}

export async function compileListFilter(
  tx: Transaction,
  workspaceId: WorkspaceId,
  filter: NormalizedListFilter,
  today: string | null,
): Promise<SQL | undefined> {
  const types = await resolveFieldTypes(tx, workspaceId, filter);
  return compileNode(filter.tree, { types, today });
}
