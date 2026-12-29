import {
  FindTasksInput,
  PRIORITY_FILTER_VALUES,
  STATUS_GROUPS,
  TASK_TYPES,
  type ActorId,
  type AgentRoot,
  type FindTasksSort,
  type ListId,
  type PriorityFilter,
  type StatusGroup,
  type TagId,
  type TaskType,
} from '@physalis/contracts';
import { decodeCursor, parseOrFail, requestHash } from '../../../shared/domain/index.ts';
import { FindTasksCursorKey } from './cursor.ts';

export const FIND_TASKS_OPERATION = 'find_tasks';

export interface FindTasksAssignees {
  readonly actorIds: readonly ActorId[];
  readonly none: boolean;
}

export interface FindTasksDueCondition {
  readonly from: string | null;
  readonly to: string | null;
  readonly overdue: boolean;
  readonly none: boolean;
}

export interface NormalizedFindTasks {
  readonly listIds: readonly ListId[] | null;
  readonly statusGroups: readonly StatusGroup[] | null;
  readonly includeClosed: boolean;
  readonly assignees: FindTasksAssignees | null;
  readonly priorities: readonly PriorityFilter[] | null;
  readonly tagIds: readonly TagId[] | null;
  readonly taskTypes: readonly TaskType[] | null;
  readonly due: FindTasksDueCondition | null;
  readonly updatedFrom: string | null;
  readonly updatedBefore: string | null;
  readonly topLevelOnly: boolean;
  readonly sort: FindTasksSort;
  readonly limit: number;
  readonly today: string;
  readonly after: FindTasksCursorKey | null;
  readonly queryHash: string;
}

function uniqueSorted<Value extends string>(values: readonly Value[] | undefined): readonly Value[] | null {
  if (values === undefined || values.length === 0) return null;
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : 1));
}

function inOrder<Value extends string>(all: readonly Value[], wanted: readonly Value[] | undefined): readonly Value[] | null {
  if (wanted === undefined || wanted.length === 0) return null;
  return all.filter((value) => wanted.includes(value));
}

function assigneesOf(wanted: readonly (ActorId | null)[] | undefined): FindTasksAssignees | null {
  if (wanted === undefined || wanted.length === 0) return null;
  const actorIds = uniqueSorted(wanted.filter((id): id is ActorId => id !== null)) ?? [];
  return { actorIds, none: wanted.includes(null) };
}

function dueOf(due: { from?: string | undefined; to?: string | undefined; overdue?: boolean | undefined; none?: boolean | undefined } | undefined): FindTasksDueCondition | null {
  if (due === undefined) return null;
  const condition = { from: due.from ?? null, to: due.to ?? null, overdue: due.overdue === true, none: due.none === true };
  return condition.from === null && condition.to === null && !condition.overdue && !condition.none ? null : condition;
}

function canonicalInstant(value: string | undefined): string | null {
  return value === undefined ? null : new Date(value).toISOString();
}

export function normalizeFindTasksInput(value: unknown, roots: readonly AgentRoot[]): NormalizedFindTasks {
  const parsed = parseOrFail(FindTasksInput, value);
  const statusGroups = inOrder(STATUS_GROUPS, parsed.statusGroups);
  const due = dueOf(parsed.due);
  const updatedFrom = canonicalInstant(parsed.updatedFrom);
  const updatedTo = canonicalInstant(parsed.updatedTo);
  const filters = {
    listIds: uniqueSorted(parsed.listIds),
    statusGroups,
    includeClosed: statusGroups === null && parsed.includeClosed,
    assignees: assigneesOf(parsed.assigneeActorIds),
    priorities: inOrder(PRIORITY_FILTER_VALUES, parsed.priorities),
    tagIds: uniqueSorted(parsed.tagIds),
    taskTypes: inOrder(TASK_TYPES, parsed.taskTypes),
    due,
    updatedFrom,
    updatedBefore: updatedTo === null ? null : new Date(Date.parse(updatedTo) + 1).toISOString(),
    topLevelOnly: parsed.topLevelOnly,
  };
  const queryHash = requestHash(FIND_TASKS_OPERATION, {
    roots: [...roots],
    sort: parsed.sort,
    listIds: filters.listIds,
    statusGroups,
    includeClosed: filters.includeClosed,
    assigneeActorIds: filters.assignees === null ? null : filters.assignees.actorIds,
    assigneeNone: filters.assignees?.none ?? false,
    priorities: filters.priorities,
    tagIds: filters.tagIds,
    taskTypes: filters.taskTypes,
    due: due === null ? null : { from: due.from, to: due.to, overdue: due.overdue, none: due.none },
    updatedFrom,
    updatedBefore: filters.updatedBefore,
    topLevelOnly: filters.topLevelOnly,
    today: due?.overdue === true ? parsed.today : null,
  });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, FindTasksCursorKey);
  return { ...filters, sort: parsed.sort, limit: parsed.limit, today: parsed.today, after, queryHash };
}

export interface FindTasksKeyRow {
  readonly id: string;
  readonly dn: number;
  readonly dv: string;
  readonly pr: number;
  readonly uc: string;
  readonly cc: string;
}

export function findTasksCursorKey(sort: FindTasksSort, row: FindTasksKeyRow): FindTasksCursorKey {
  switch (sort) {
    case 'due':
      return FindTasksCursorKey.parse({ s: sort, dn: row.dn, dv: row.dv, pr: row.pr, id: row.id });
    case 'priority':
      return FindTasksCursorKey.parse({ s: sort, pr: row.pr, dn: row.dn, dv: row.dv, id: row.id });
    case 'updated':
      return FindTasksCursorKey.parse({ s: sort, c: row.uc, id: row.id });
    case 'created':
      return FindTasksCursorKey.parse({ s: sort, c: row.cc, id: row.id });
  }
}
