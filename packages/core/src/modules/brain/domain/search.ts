import {
  SearchTasksInput,
  STATUS_GROUPS,
  type ListId,
  type ParsedSearchTasksInput,
  type StatusGroup,
  type TaskRef,
} from '@physalis/contracts';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { SearchCursorKey } from './cursor.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { taskRefFrom } from '../../../shared/domain/index.ts';

export const SEARCH_TASKS_OPERATION = 'search_tasks';

export interface NormalizedSearch {
  readonly q: ParsedSearchTasksInput['q'];
  readonly limit: ParsedSearchTasksInput['limit'];
  readonly exactRef: TaskRef | null;
  readonly listIds: readonly ListId[] | null;
  readonly statusGroups: readonly StatusGroup[] | null;
  readonly updatedFrom: string | null;
  readonly updatedTo: string | null;
  readonly updatedBefore: string | null;
  readonly after: SearchCursorKey | null;
  readonly queryHash: string;
}

function canonicalInstant(value: string | undefined): string | null {
  return value === undefined ? null : new Date(value).toISOString();
}

export function normalizeSearchInput(value: unknown): NormalizedSearch {
  const parsed = parseOrFail(SearchTasksInput, value);
  const q = parsed.q.normalize('NFC');
  const wantedLists = parsed.listIds ?? [];
  const wantedGroups = parsed.statusGroups ?? [];
  const listIds = wantedLists.length === 0 ? null : [...new Set(wantedLists)].sort();
  const statusGroups = wantedGroups.length === 0 ? null : STATUS_GROUPS.filter((group) => wantedGroups.includes(group));
  const updatedFrom = canonicalInstant(parsed.updatedFrom);
  const updatedTo = canonicalInstant(parsed.updatedTo);
  const updatedBefore = updatedTo === null ? null : new Date(Date.parse(updatedTo) + 1).toISOString();
  const queryHash = requestHash(SEARCH_TASKS_OPERATION, { q, listIds, statusGroups, updatedFrom, updatedTo });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, SearchCursorKey);
  return { q, limit: parsed.limit, exactRef: taskRefFrom(q), listIds, statusGroups, updatedFrom, updatedTo, updatedBefore, after, queryHash };
}
