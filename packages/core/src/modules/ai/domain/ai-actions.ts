import {
  AI_CONTEXT_CHECKLIST_ITEM_CHARS,
  AI_CONTEXT_CHECKLIST_ITEMS,
  AI_CONTEXT_COMMENT_CHARS,
  AI_CONTEXT_COMMENTS,
  AI_CONTEXT_DESCRIPTION_CHARS,
  AI_CONTEXT_FIELD_OPTIONS,
  AI_CONTEXT_FIELDS,
  AI_CONTEXT_PEOPLE,
  AI_CONTEXT_STATUSES,
  AI_CONTEXT_SUBTASKS,
  AI_CONTEXT_TAGS,
  AI_DESCRIPTION_MAX,
  AI_SUBTASKS_MAX,
  FILTER_FIELD_PREFIX,
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NODES_MAX,
  TITLE_MAX_LENGTH,
  type AiBasisItem,
  AiListContext,
  AiTaskContext,
  type FilterCondition,
  type FilterDraftCondition,
  type FilterDraftGroup,
  type FilterFieldId,
  type FilterGroup,
  type FilterNode,
  type FilterValue,
} from '@physalis/contracts';
import type { z } from 'zod';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { fieldTypeOperators, nativeFilterOperators, normalizeListFilter } from '../../../shared/domain/index.ts';

export type AiTaskContextInput = z.input<typeof AiTaskContext>;
export type AiListContextInput = z.input<typeof AiListContext>;

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const last = head.charCodeAt(head.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head;
}

export interface RawTaskContext {
  readonly spaceId: string;
  readonly localOnly: boolean;
  readonly title: string;
  readonly taskType: AiTaskContextInput['taskType'];
  readonly description: string;
  readonly parentTitle: string | null;
  readonly subtasks: readonly string[];
  readonly checklist: readonly string[];
  readonly comments: readonly string[];
  readonly counts: AiTaskContextInput['counts'];
}

export function limitTaskContext(raw: RawTaskContext): AiTaskContextInput {
  return {
    spaceId: raw.spaceId,
    localOnly: raw.localOnly,
    title: raw.title,
    taskType: raw.taskType,
    description: cut(raw.description, AI_CONTEXT_DESCRIPTION_CHARS),
    parentTitle: raw.parentTitle,
    subtasks: raw.subtasks.slice(0, AI_CONTEXT_SUBTASKS),
    checklist: raw.checklist.slice(0, AI_CONTEXT_CHECKLIST_ITEMS).map((item) => cut(item, AI_CONTEXT_CHECKLIST_ITEM_CHARS)),
    comments: raw.comments.slice(-AI_CONTEXT_COMMENTS).map((comment) => cut(comment, AI_CONTEXT_COMMENT_CHARS)),
    counts: raw.counts,
  };
}

export function limitListContext(raw: AiListContextInput): AiListContextInput {
  return {
    spaceId: raw.spaceId,
    localOnly: raw.localOnly,
    fields: raw.fields.slice(0, AI_CONTEXT_FIELDS).map((field) => ({ ...field, options: field.options.slice(0, AI_CONTEXT_FIELD_OPTIONS) })),
    statuses: raw.statuses.slice(0, AI_CONTEXT_STATUSES),
    people: raw.people.slice(0, AI_CONTEXT_PEOPLE),
    tags: raw.tags.slice(0, AI_CONTEXT_TAGS),
  };
}

export function taskBasis(context: Pick<AiTaskContextInput, 'parentTitle' | 'description' | 'subtasks' | 'checklist' | 'comments'>): AiBasisItem[] {
  const basis: AiBasisItem[] = [{ kind: 'title', count: null }];
  if (context.parentTitle !== null) basis.push({ kind: 'parent', count: null });
  if (context.description !== '') basis.push({ kind: 'description', count: null });
  if (context.subtasks.length > 0) basis.push({ kind: 'subtasks', count: context.subtasks.length });
  if (context.checklist.length > 0) basis.push({ kind: 'checklist', count: context.checklist.length });
  if (context.comments.length > 0) basis.push({ kind: 'comments', count: context.comments.length });
  return basis;
}

export function listBasis(context: Pick<AiListContextInput, 'fields' | 'people' | 'tags'>): AiBasisItem[] {
  const basis: AiBasisItem[] = [{ kind: 'fields', count: context.fields.length }];
  if (context.people.length > 0) basis.push({ kind: 'people', count: context.people.length });
  if (context.tags.length > 0) basis.push({ kind: 'tags', count: context.tags.length });
  return basis;
}

function clean(text: string): string {
  return text.normalize('NFC').replaceAll('\u0000', '');
}

export function finishDescription(markdown: string): string | null {
  const text = clean(markdown).trim();
  return text === '' || text.length > AI_DESCRIPTION_MAX ? null : text;
}

const lowerTitle = (title: string): string => clean(title).trim().toLowerCase();

export function finishSubtasks(titles: readonly string[], existing: readonly string[]): string[] {
  const taken = new Set(existing.map(lowerTitle));
  const kept: string[] = [];
  for (const raw of titles) {
    const title = clean(raw).trim();
    const key = lowerTitle(title);
    if (title === '' || title.length > TITLE_MAX_LENGTH || taken.has(key)) continue;
    taken.add(key);
    kept.push(title);
    if (kept.length === AI_SUBTASKS_MAX) break;
  }
  return kept;
}

interface ListIndex {
  readonly statuses: ReadonlyMap<string, string>;
  readonly people: ReadonlyMap<string, string>;
  readonly tags: ReadonlyMap<string, string>;
  readonly fields: ReadonlyMap<string, { readonly id: string; readonly type: AiListContextInput['fields'][number]['type']; readonly options: ReadonlyMap<string, string> }>;
}

const byLowerId = (items: readonly { readonly id: string }[]): Map<string, string> => new Map(items.map((item) => [item.id.toLowerCase(), item.id]));

function indexOf(list: AiListContextInput): ListIndex {
  return {
    statuses: byLowerId(list.statuses),
    people: byLowerId(list.people),
    tags: byLowerId(list.tags),
    fields: new Map(list.fields.map((field) => [field.id.toLowerCase(), { id: field.id, type: field.type, options: byLowerId(field.options) }])),
  };
}

function resolveField(field: FilterFieldId, index: ListIndex): { readonly field: FilterFieldId; readonly operators: readonly string[]; readonly ids: ReadonlyMap<string, string> | null } | null {
  if (field.startsWith(FILTER_FIELD_PREFIX)) {
    const found = index.fields.get(field.slice(FILTER_FIELD_PREFIX.length).toLowerCase());
    if (found === undefined) return null;
    return { field: `${FILTER_FIELD_PREFIX}${found.id}`, operators: fieldTypeOperators(found.type), ids: found.type === 'dropdown' ? found.options : null };
  }
  const operators = nativeFilterOperators(field);
  if (operators === undefined) return null;
  const ids = field === 'status' ? index.statuses : field === 'assignee' ? index.people : field === 'tag' ? index.tags : null;
  return { field, operators, ids };
}

function knownValue(value: FilterValue, ids: ReadonlyMap<string, string> | null): FilterValue | undefined {
  if (ids === null || !Array.isArray(value)) return value;
  const known = value.map((id) => ids.get(id.toLowerCase()));
  return known.every((id) => id !== undefined) ? [...new Set(known)] : undefined;
}

function tidyValue(value: FilterValue): FilterValue {
  return typeof value === 'string' ? value.normalize('NFC').trim() : value;
}

function passesFilterRules(condition: FilterCondition): boolean {
  const probe: FilterGroup = { kind: 'group', id: 'probe', combinator: 'and', children: [condition] };
  try {
    return normalizeListFilter(probe, { path: [], today: null, requireToday: false }) !== null;
  } catch (error) {
    if (error instanceof DomainFailure) return false;
    throw error;
  }
}

interface Build {
  readonly index: ListIndex;
  readonly newId: () => string;
  nodes: number;
}

function buildCondition(draft: FilterDraftCondition, build: Build): FilterCondition | null {
  if (build.nodes >= FILTER_NODES_MAX) return null;
  const resolved = resolveField(draft.field, build.index);
  if (resolved === null || !resolved.operators.includes(draft.operator)) return null;
  const value = knownValue(tidyValue(draft.value), resolved.ids);
  if (value === undefined) return null;
  const condition: FilterCondition = { kind: 'condition', id: build.newId(), field: resolved.field, operator: draft.operator, value };
  if (!passesFilterRules(condition)) return null;
  build.nodes += 1;
  return condition;
}

function buildGroup(draft: FilterDraftGroup, depth: number, build: Build): FilterGroup | null {
  if (depth > FILTER_MAX_DEPTH || build.nodes >= FILTER_NODES_MAX) return null;
  build.nodes += 1;
  const id = build.newId();
  const children: FilterNode[] = [];
  for (const child of draft.children) {
    const built = 'children' in child ? buildGroup(child, depth + 1, build) : buildCondition(child, build);
    if (built !== null) children.push(built);
  }
  if (children.length === 0) {
    build.nodes -= 1;
    return null;
  }
  return { kind: 'group', id, combinator: draft.combinator, children };
}

export function finishFilter(draft: FilterDraftGroup | null, list: AiListContextInput, newId: () => string): FilterGroup | null {
  if (draft === null) return null;
  const root = buildGroup(draft, 0, { index: indexOf(list), newId, nodes: 0 });
  return root === null || JSON.stringify(root).length > FILTER_JSON_MAX ? null : root;
}
