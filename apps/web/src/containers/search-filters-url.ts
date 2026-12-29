import { IsoDate, ListId } from '@physalis/contracts';
import { STATUS_GROUPS, type SearchFilters, type SearchKindFilter, type SearchPeriod, type StatusGroup } from '@physalis/ui';

export type SearchFilterUrl = {
  type?: string;
  lists?: string;
  status?: string;
  period?: string;
  from?: string;
  to?: string;
};

const KIND_PARAMS: Record<Exclude<SearchKindFilter, 'all'>, string> = { task: 'tasks', doc: 'docs' };

const PERIOD_PARAMS: Record<Exclude<SearchPeriod['kind'], 'any'>, string> = {
  today: 'today',
  'last-7-days': '7-days',
  'last-30-days': '30-days',
  custom: 'custom',
};

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function kindOf(text: string | null): SearchKindFilter {
  switch (text) {
    case KIND_PARAMS.task:
      return 'task';
    case KIND_PARAMS.doc:
      return 'doc';
    case null:
    default:
      return 'all';
  }
}

function listIdsOf(text: string | null): string[] {
  if (text === null) return [];
  const ids = text.split(',').filter((id) => ListId.safeParse(id).success);
  return [...new Set(ids)];
}

function statusGroupsOf(text: string | null): StatusGroup[] {
  if (text === null) return [];
  const wanted = text.split(',');
  return STATUS_GROUPS.filter((group) => wanted.includes(group));
}

function dateOf(text: string | null): string | null {
  return text !== null && IsoDate.safeParse(text).success ? text : null;
}

function periodOf(params: Readonly<Record<string, unknown>>): SearchPeriod {
  switch (textOf(params['period'])) {
    case PERIOD_PARAMS.today:
      return { kind: 'today' };
    case PERIOD_PARAMS['last-7-days']:
      return { kind: 'last-7-days' };
    case PERIOD_PARAMS['last-30-days']:
      return { kind: 'last-30-days' };
    case PERIOD_PARAMS.custom:
      return { kind: 'custom', from: dateOf(textOf(params['from'])), to: dateOf(textOf(params['to'])) };
    case null:
    default:
      return { kind: 'any' };
  }
}

export function filtersFromSearch(params: Readonly<Record<string, unknown>>): SearchFilters {
  return {
    kind: kindOf(textOf(params['type'])),
    listIds: listIdsOf(textOf(params['lists'])),
    statusGroups: statusGroupsOf(textOf(params['status'])),
    period: periodOf(params),
  };
}

export function filterSearchOf(params: Readonly<Record<string, unknown>>): SearchFilterUrl {
  return searchFromFilters(filtersFromSearch(params));
}

export function searchFromFilters(filters: SearchFilters): SearchFilterUrl {
  const { period } = filters;
  return {
    ...(filters.kind === 'all' ? {} : { type: KIND_PARAMS[filters.kind] }),
    ...(filters.listIds.length === 0 ? {} : { lists: filters.listIds.join(',') }),
    ...(filters.statusGroups.length === 0 ? {} : { status: STATUS_GROUPS.filter((group) => filters.statusGroups.includes(group)).join(',') }),
    ...(period.kind === 'any' ? {} : { period: PERIOD_PARAMS[period.kind] }),
    ...(period.kind === 'custom' && period.from !== null ? { from: period.from } : {}),
    ...(period.kind === 'custom' && period.to !== null ? { to: period.to } : {}),
  };
}

export function knownListsOnly(filters: SearchFilters, listIds: Iterable<string>): SearchFilters {
  const known = new Set(listIds);
  const kept = filters.listIds.filter((id) => known.has(id));
  return kept.length === filters.listIds.length ? filters : { ...filters, listIds: kept };
}
