import {
  CreateViewInput,
  FIELD_REF_PREFIX,
  FieldId,
  ListId,
  SaveOriginViewInput,
  SEARCH_QUERY_MAX_LENGTH,
  UpdateViewInput,
  validation,
  VIEW_NAME_MAX,
  ViewId,
  type FieldType,
  type TagId,
  type ValidationIssue,
  type ViewKind,
  type ViewOptions,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { validateViewFilter } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const CREATE_VIEW_OPERATION = 'create_view';
export const UPDATE_VIEW_OPERATION = 'update_view';
export const DELETE_VIEW_OPERATION = 'delete_view';
export const SAVE_ORIGIN_VIEW_OPERATION = 'save_origin_view';

export type NormalizedListViews = { readonly listId: ListId };
export type NormalizedCreateView = { readonly listId: ListId; readonly kind: ViewKind; readonly name: string; readonly options: ViewOptions };
export type NormalizedUpdateView = {
  readonly listId: ListId;
  readonly viewId: ViewId;
  readonly expectedRevision: number;
  readonly name: string | null;
  readonly options: ViewOptions | null;
};
export type NormalizedDeleteView = { readonly listId: ListId; readonly viewId: ViewId };
export type NormalizedSaveOriginView = {
  readonly listId: ListId;
  readonly kind: ViewKind;
  readonly expectedRevision: number | null;
  readonly options: ViewOptions;
};

export function normalizeViewName(name: string): string {
  const issues: ValidationIssue[] = [];
  const normalized = normalizeText(name, ['name'], VIEW_NAME_MAX, issues);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return normalized;
}

function duplicateIssues(key: string, values: readonly string[]): ValidationIssue[] {
  const seen = new Set<string>();
  return values.flatMap((value, index): ValidationIssue[] => {
    if (seen.has(value)) return [{ path: ['options', key, index], code: 'duplicate_value' }];
    seen.add(value);
    return [];
  });
}

export function normalizeViewOptions(options: ViewOptions): ViewOptions {
  const issues: ValidationIssue[] = [];
  const query = normalizeText(options.query, ['options', 'query'], SEARCH_QUERY_MAX_LENGTH, issues);
  issues.push(
    ...duplicateIssues('columns', options.columns),
    ...duplicateIssues('cardFieldIds', options.cardFieldIds),
    ...duplicateIssues('tagIds', options.tagIds),
    ...duplicateIssues('priorities', options.priorities),
    ...duplicateIssues('types', options.types),
  );
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  validateViewFilter(options.filter, ['options', 'filter']);
  return { ...options, query };
}

export function fieldIdOfRef(ref: string): FieldId | null {
  return ref.startsWith(FIELD_REF_PREFIX) ? FieldId.parse(ref.slice(FIELD_REF_PREFIX.length)) : null;
}

export function viewReferences(options: ViewOptions): { readonly tagIds: readonly TagId[]; readonly fieldIds: readonly FieldId[] } {
  const fieldIds = new Set<FieldId>(options.cardFieldIds);
  for (const column of options.columns) {
    const id = fieldIdOfRef(column);
    if (id !== null) fieldIds.add(id);
  }
  const grouped = fieldIdOfRef(options.groupBy);
  if (grouped !== null) fieldIds.add(grouped);
  return { tagIds: [...new Set(options.tagIds)].sort(), fieldIds: [...fieldIds].sort() };
}

export function referenceIssues(options: ViewOptions, knownTagIds: ReadonlySet<string>, knownFields: ReadonlyMap<string, FieldType>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  options.tagIds.forEach((id, index) => {
    if (!knownTagIds.has(id)) issues.push({ path: ['options', 'tagIds', index], code: 'unknown_tag' });
  });
  options.columns.forEach((column, index) => {
    const id = fieldIdOfRef(column);
    if (id !== null && !knownFields.has(id)) issues.push({ path: ['options', 'columns', index], code: 'unknown_field' });
  });
  options.cardFieldIds.forEach((id, index) => {
    if (!knownFields.has(id)) issues.push({ path: ['options', 'cardFieldIds', index], code: 'unknown_field' });
  });
  const grouped = fieldIdOfRef(options.groupBy);
  if (grouped !== null) {
    const type = knownFields.get(grouped);
    if (type === undefined) issues.push({ path: ['options', 'groupBy'], code: 'unknown_field' });
    else if (type !== 'dropdown') issues.push({ path: ['options', 'groupBy'], code: 'invalid_group_by' });
  }
  return issues;
}

export function normalizeListViewsInput(listId: unknown): NormalizedListViews {
  return { listId: parseOrFail(ListId, listId, ['listId']) };
}

export function normalizeCreateViewInput(listId: unknown, value: unknown): NormalizedCreateView {
  const id = parseOrFail(ListId, listId, ['listId']);
  const parsed = parseOrFail(CreateViewInput, value);
  return { listId: id, kind: parsed.kind, name: normalizeViewName(parsed.name), options: normalizeViewOptions(parsed.options) };
}

export function normalizeUpdateViewInput(listId: unknown, viewId: unknown, value: unknown): NormalizedUpdateView {
  const list = parseOrFail(ListId, listId, ['listId']);
  const view = parseOrFail(ViewId, viewId, ['viewId']);
  const parsed = parseOrFail(UpdateViewInput, value);
  if (parsed.name === undefined && parsed.options === undefined) throw new DomainFailure(validation([{ path: [], code: 'empty_update' }]));
  return {
    listId: list,
    viewId: view,
    expectedRevision: parsed.expectedRevision,
    name: parsed.name === undefined ? null : normalizeViewName(parsed.name),
    options: parsed.options === undefined ? null : normalizeViewOptions(parsed.options),
  };
}

export function normalizeDeleteViewInput(listId: unknown, viewId: unknown): NormalizedDeleteView {
  return { listId: parseOrFail(ListId, listId, ['listId']), viewId: parseOrFail(ViewId, viewId, ['viewId']) };
}

export function normalizeSaveOriginViewInput(listId: unknown, value: unknown): NormalizedSaveOriginView {
  const id = parseOrFail(ListId, listId, ['listId']);
  const parsed = parseOrFail(SaveOriginViewInput, value);
  return { listId: id, kind: parsed.kind, expectedRevision: parsed.expectedRevision, options: normalizeViewOptions(parsed.options) };
}

export function pruneTagFromOptions(options: ViewOptions, tagId: string): ViewOptions {
  if (!options.tagIds.some((id) => id === tagId)) return options;
  return { ...options, tagIds: options.tagIds.filter((id) => id !== tagId) };
}

export function pruneFieldFromOptions(options: ViewOptions, fieldId: string): ViewOptions {
  const ref = `${FIELD_REF_PREFIX}${fieldId}`;
  const cited = options.columns.some((column) => column === ref) || options.cardFieldIds.some((id) => id === fieldId) || options.groupBy === ref;
  if (!cited) return options;
  return {
    ...options,
    columns: options.columns.filter((column) => column !== ref),
    cardFieldIds: options.cardFieldIds.filter((id) => id !== fieldId),
    groupBy: options.groupBy === ref ? 'status' : options.groupBy,
  };
}
