import {
  ListTasksInput,
  PRIORITY_FILTER_VALUES,
  TASK_TYPES,
  validation,
  type ActorId,
  type ListId,
  type ListSort,
  type PriorityFilter,
  type TagId,
  type TaskRef,
  type TaskType,
} from '@physalis/contracts';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { ListCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { taskRefFrom } from '../../../shared/domain/index.ts';
import { normalizeListFilter, type NormalizedListFilter } from '../../../shared/domain/index.ts';
import { hasNul } from '../../../shared/domain/index.ts';
import { escapeLike } from '../../../shared/domain/index.ts';

export const LIST_TASKS_OPERATION = 'list_tasks';

export interface ListSearch {
  readonly exactRef: TaskRef | null;
  readonly likeText: string;
}

export interface NormalizedListFilters {
  readonly priorities: readonly PriorityFilter[] | null;
  readonly taskTypes: readonly TaskType[] | null;
  readonly assigneeActorId: ActorId | null;
  readonly tagIds: readonly TagId[] | null;
  readonly showClosed: boolean;
  readonly search: ListSearch | null;
  readonly advanced: NormalizedListFilter | null;
}

export interface NormalizedListTasks {
  readonly listId: ListId;
  readonly sort: ListSort;
  readonly filters: NormalizedListFilters;
  readonly limit: number;
  readonly today: string | null;
  readonly after: ListCursorKey | null;
  readonly queryHash: string;
}

function uniqueSorted(ids: readonly TagId[] | undefined): readonly TagId[] | null {
  if (ids === undefined || ids.length === 0) return null;
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : 1));
}

function inOrder<Value extends string>(all: readonly Value[], wanted: readonly Value[] | undefined): readonly Value[] | null {
  if (wanted === undefined || wanted.length === 0) return null;
  return all.filter((value) => wanted.includes(value));
}

export function normalizeListTasksInput(value: unknown): NormalizedListTasks {
  const parsed = parseOrFail(ListTasksInput, value);
  const q = (parsed.filters.q ?? '').normalize('NFC');
  if (hasNul(q)) throw new DomainFailure(validation([{ path: ['filters', 'q'], code: 'invalid_character' }]));
  const advanced = normalizeListFilter(parsed.filters.filter, {
    path: ['filters', 'filter'],
    today: parsed.today,
    requireToday: true,
  });
  const requestedToday = parsed.today ?? null;
  const today = advanced?.usesToday === true ? requestedToday : null;
  const filters: NormalizedListFilters = {
    priorities: inOrder(PRIORITY_FILTER_VALUES, parsed.filters.priorities),
    taskTypes: inOrder(TASK_TYPES, parsed.filters.taskTypes),
    assigneeActorId: parsed.filters.assigneeActorId ?? null,
    tagIds: uniqueSorted(parsed.filters.tagIds),
    showClosed: parsed.filters.showClosed,
    search: q === '' ? null : { exactRef: taskRefFrom(q), likeText: escapeLike(q) },
    advanced,
  };
  const queryHash = requestHash(LIST_TASKS_OPERATION, {
    listId: parsed.listId,
    sort: parsed.sort,
    priorities: filters.priorities,
    taskTypes: filters.taskTypes,
    assigneeActorId: filters.assigneeActorId,
    tagIds: filters.tagIds,
    showClosed: filters.showClosed,
    q: q === '' ? null : q,
    filter: advanced?.tree,
    today: today ?? undefined,
  });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, ListCursorKey);
  if (after !== null && after.s !== parsed.sort) {
    throw new DomainFailure(validation([{ path: ['cursor'], code: 'invalid_cursor' }]));
  }
  return { listId: parsed.listId, sort: parsed.sort, filters, limit: parsed.limit, today, after, queryHash };
}

export interface ListKeyRow {
  readonly g: number;
  readonly sp: string;
  readonly si: string;
  readonly dn: number;
  readonly dv: string;
  readonly pr: number;
  readonly tp: string;
  readonly id: string;
}

export function listCursorKey(sort: ListSort, row: ListKeyRow): ListCursorKey {
  const base = { g: row.g, sp: row.sp, si: row.si, tp: row.tp, id: row.id };
  switch (sort) {
    case 'manual':
      return ListCursorKey.parse({ s: sort, ...base });
    case 'due':
      return ListCursorKey.parse({ s: sort, ...base, dn: row.dn, dv: row.dv });
    case 'priority':
      return ListCursorKey.parse({ s: sort, ...base, pr: row.pr });
  }
}
