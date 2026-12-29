import {
  CreateStatusInput,
  DeleteStatusQuery,
  findStatusTemplate,
  ListId,
  LOCALES,
  ReorderStatusInput,
  ReplaceStatusesInput,
  STATUS_ERROR_CODES,
  STATUS_GROUPS,
  STATUS_NAME_MAX,
  StatusId,
  STATUSES_PER_LIST_MAX,
  UpdateStatusFields,
  validation,
  type CategoryColor,
  type Locale,
  type StatusGroup,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { comparePositions, keyBetween, neighborGap, positionAfter } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_STATUS_OPERATION = 'create_status';
export const UPDATE_STATUS_OPERATION = 'update_status';
export const REORDER_STATUS_OPERATION = 'reorder_status';
export const DELETE_STATUS_OPERATION = 'delete_status';
export const REPLACE_STATUSES_OPERATION = 'replace_statuses';

export type NormalizedCreateStatus = { readonly listId: ListId; readonly name: string; readonly color: CategoryColor; readonly group: StatusGroup };
export type NormalizedUpdateStatus = {
  readonly listId: ListId;
  readonly statusId: StatusId;
  readonly name: string | null;
  readonly color: CategoryColor | null;
  readonly group: StatusGroup | null;
};
export type NormalizedReorderStatus = {
  readonly listId: ListId;
  readonly statusId: StatusId;
  readonly beforeStatusId: StatusId | null;
  readonly afterStatusId: StatusId | null;
};
export type NormalizedDeleteStatus = { readonly listId: ListId; readonly statusId: StatusId; readonly targetStatusId: StatusId | null };
export type NormalizedStatusSource = { readonly kind: 'template'; readonly templateId: string } | { readonly kind: 'list'; readonly listId: ListId };
export type NormalizedReplaceStatuses = { readonly listId: ListId; readonly source: NormalizedStatusSource };

export interface StatusEntry {
  readonly name: string;
  readonly color: CategoryColor;
  readonly group: StatusGroup;
  readonly aliases?: readonly string[];
}

export interface RankedStatus {
  readonly id: string;
  readonly group: StatusGroup;
  readonly position: string;
}

function issue(path: readonly (string | number)[], code: string): DomainFailure {
  return new DomainFailure(validation([{ path: [...path], code }]));
}

export function normalizeStatusName(name: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(name, ['name'], STATUS_NAME_MAX, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

export function statusNameKey(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

function parseListId(listId: unknown): ListId {
  return parseOrFail(ListId, listId, ['listId']);
}

function parseStatusId(statusId: unknown): StatusId {
  return parseOrFail(StatusId, statusId, ['statusId']);
}

export function normalizeCreateStatusInput(listId: unknown, value: unknown): NormalizedCreateStatus {
  const list = parseListId(listId);
  const parsed = parseOrFail(CreateStatusInput, value);
  return { listId: list, name: normalizeStatusName(parsed.name), color: parsed.color, group: parsed.group };
}

export function normalizeUpdateStatusInput(listId: unknown, statusId: unknown, value: unknown): NormalizedUpdateStatus {
  const list = parseListId(listId);
  const id = parseStatusId(statusId);
  const parsed = parseOrFail(UpdateStatusFields, value);
  if (parsed.name === undefined && parsed.color === undefined && parsed.group === undefined) throw issue([], STATUS_ERROR_CODES.emptyChanges);
  return {
    listId: list,
    statusId: id,
    name: parsed.name === undefined ? null : normalizeStatusName(parsed.name),
    color: parsed.color ?? null,
    group: parsed.group ?? null,
  };
}

export function normalizeReorderStatusInput(listId: unknown, statusId: unknown, value: unknown): NormalizedReorderStatus {
  const list = parseListId(listId);
  const id = parseStatusId(statusId);
  const parsed = parseOrFail(ReorderStatusInput, value);
  return { listId: list, statusId: id, beforeStatusId: parsed.beforeStatusId, afterStatusId: parsed.afterStatusId };
}

export function normalizeDeleteStatusInput(listId: unknown, statusId: unknown, query: unknown): NormalizedDeleteStatus {
  const list = parseListId(listId);
  const id = parseStatusId(statusId);
  const parsed = parseOrFail(DeleteStatusQuery, query);
  return { listId: list, statusId: id, targetStatusId: parsed.targetStatusId ?? null };
}

export function normalizeReplaceStatusesInput(listId: unknown, value: unknown): NormalizedReplaceStatuses {
  const list = parseListId(listId);
  const { source } = parseOrFail(ReplaceStatusesInput, value);
  if (source.kind === 'template') {
    if (findStatusTemplate(source.templateId) === undefined) throw issue(['source', 'templateId'], STATUS_ERROR_CODES.unknownTemplate);
    return { listId: list, source: { kind: 'template', templateId: source.templateId } };
  }
  if (source.listId === list) throw issue(['source', 'listId'], STATUS_ERROR_CODES.sameList);
  return { listId: list, source: { kind: 'list', listId: source.listId } };
}

export function templateEntries(templateId: string, locale: Locale): StatusEntry[] {
  const languages = LOCALES.map((language) => findStatusTemplate(templateId, language)?.statuses ?? []);
  return (findStatusTemplate(templateId, locale)?.statuses ?? []).map((entry, index) => ({
    ...entry,
    aliases: languages.flatMap((statuses) => statuses.slice(index, index + 1)).map((status) => status.name),
  }));
}

export function compareStatusOrder(a: RankedStatus, b: RankedStatus): number {
  const byGroup = STATUS_GROUPS.indexOf(a.group) - STATUS_GROUPS.indexOf(b.group);
  if (byGroup !== 0) return byGroup;
  const byPosition = comparePositions(a.position, b.position);
  if (byPosition !== 0) return byPosition;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function firstOfGroup<Status extends RankedStatus>(statuses: readonly Status[], group: StatusGroup): Status | undefined {
  return [...statuses].filter((status) => status.group === group).sort(compareStatusOrder)[0];
}

const REQUIRED_GROUPS: readonly StatusGroup[] = ['not_started', 'closed'];

export function assertGroupsCovered(groups: readonly StatusGroup[], path: readonly (string | number)[]): void {
  if (REQUIRED_GROUPS.some((group) => !groups.includes(group))) throw issue(path, STATUS_ERROR_CODES.lastInGroup);
}

export function assertWithinLimit(count: number): void {
  if (count > STATUSES_PER_LIST_MAX) throw issue([], STATUS_ERROR_CODES.statusLimit);
}

export function endOfGroup(statuses: readonly RankedStatus[], group: StatusGroup, exceptId: string | null = null): string {
  const positions = statuses
    .filter((status) => status.group === group && status.id !== exceptId)
    .map((status) => status.position)
    .sort(comparePositions);
  return positionAfter(positions.at(-1) ?? null);
}

export function assertGroupChangeAllowed(statuses: readonly RankedStatus[], statusId: string, group: StatusGroup): void {
  assertGroupsCovered(
    statuses.map((status) => (status.id === statusId ? group : status.group)),
    ['group'],
  );
}

export type StatusReorderPlan =
  | { readonly unchanged: true }
  | { readonly unchanged: false; readonly position: string; readonly updates: readonly { readonly id: string; readonly position: string }[] };

export function planStatusReorder(group: readonly RankedStatus[], request: NormalizedReorderStatus): StatusReorderPlan {
  const column = [...group].sort(compareStatusOrder);
  const others = column.filter((status) => status.id !== request.statusId);
  const gap = neighborGap(others, { before: request.beforeStatusId, after: request.afterStatusId });
  if (column.findIndex((status) => status.id === request.statusId) === gap) return { unchanged: true };
  const position = keyBetween(others[gap - 1]?.position ?? null, others[gap]?.position ?? null);
  if (position !== null) return { unchanged: false, position, updates: [{ id: request.statusId, position }] };
  const ordered = [...others.slice(0, gap).map((status) => status.id), request.statusId, ...others.slice(gap).map((status) => status.id)];
  let previous: string | null = null;
  let moved = '';
  const updates = ordered.map((id) => {
    previous = positionAfter(previous);
    if (id === request.statusId) moved = previous;
    return { id, position: previous };
  });
  return { unchanged: false, position: moved, updates };
}

export interface StatusUsage {
  readonly live: number;
  readonly rows: number;
}

export function planStatusDeletion(statuses: readonly RankedStatus[], doomed: RankedStatus, targetId: string | null, usage: StatusUsage): string | null {
  const rest = statuses.filter((status) => status.id !== doomed.id);
  assertGroupsCovered(
    rest.map((status) => status.group),
    ['statusId'],
  );
  if (targetId === doomed.id) throw issue(['targetStatusId'], STATUS_ERROR_CODES.destinationIsSource);
  if (targetId !== null) return targetId;
  if (usage.live > 0) throw issue(['targetStatusId'], STATUS_ERROR_CODES.destinationRequired);
  if (usage.rows === 0) return null;
  const preference = (candidate: RankedStatus) => (candidate.group === doomed.group ? 0 : candidate.group === 'not_started' ? 1 : 2);
  const rank = (a: RankedStatus, b: RankedStatus) => preference(a) - preference(b) || compareStatusOrder(a, b);
  return rest.reduce((best, candidate) => (rank(candidate, best) < 0 ? candidate : best)).id;
}

export interface CurrentStatus {
  readonly id: string;
  readonly name: string;
  readonly group: StatusGroup;
  readonly usage: StatusUsage;
}

export interface ReplacementPlan {
  readonly entries: readonly (StatusEntry & { readonly keptId: string | null; readonly position: string })[];
  readonly removed: readonly { readonly id: string; readonly targetIndex: number | null; readonly live: number }[];
}

export function planReplacement(current: readonly CurrentStatus[], next: readonly StatusEntry[]): ReplacementPlan {
  assertGroupsCovered(
    next.map((entry) => entry.group),
    ['source'],
  );
  assertWithinLimit(next.length);
  const byKey = new Map(current.map((status) => [`${status.group}:${statusNameKey(status.name)}`, status.id]));
  const taken = new Set<string>();
  const claim = (group: StatusGroup, name: string): string | null => {
    const id = byKey.get(`${group}:${statusNameKey(name)}`);
    if (id === undefined || taken.has(id)) return null;
    taken.add(id);
    return id;
  };
  const named = next.map((entry) => claim(entry.group, entry.name));
  const keptIds = next.map((entry, index) => named[index] ?? (entry.aliases ?? []).reduce<string | null>((found, alias) => found ?? claim(entry.group, alias), null));
  let previous: string | null = null;
  const entries = next.map((entry, index) => {
    previous = positionAfter(previous);
    return { name: entry.name.normalize('NFC'), color: entry.color, group: entry.group, keptId: keptIds[index] ?? null, position: previous };
  });
  const kept = new Set(entries.map((entry) => entry.keptId));
  const firstIndex = (group: StatusGroup) => entries.findIndex((entry) => entry.group === group);
  const removed = current
    .filter((status) => !kept.has(status.id))
    .map((status) => {
      if (status.usage.rows === 0) return { id: status.id, targetIndex: null, live: 0 };
      const sameGroup = firstIndex(status.group);
      if (sameGroup >= 0) return { id: status.id, targetIndex: sameGroup, live: status.usage.live };
      if (status.usage.live > 0) throw issue(['source'], STATUS_ERROR_CODES.statusMapping);
      return { id: status.id, targetIndex: firstIndex('not_started'), live: 0 };
    });
  return { entries, removed };
}
