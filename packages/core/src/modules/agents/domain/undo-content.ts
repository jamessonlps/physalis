import { SET_FIELD_VALUE_OPERATION } from '@physalis/contracts';
import { z } from 'zod';
import { ADD_CHECKLIST_ITEM_OPERATION, CREATE_CHECKLIST_OPERATION, UPDATE_CHECKLIST_ITEM_OPERATION } from '../../task-content/domain/checklists.ts';
import { SET_TASK_PARENT_OPERATION } from '../../tasks/domain/set-task-parent.ts';
import { ADD_TAG_OPERATION, REMOVE_TAG_OPERATION } from '../../task-content/domain/tags.ts';

export const CONTENT_UNDO_OPERATIONS = [
  ADD_TAG_OPERATION,
  REMOVE_TAG_OPERATION,
  SET_FIELD_VALUE_OPERATION,
  CREATE_CHECKLIST_OPERATION,
  ADD_CHECKLIST_ITEM_OPERATION,
  UPDATE_CHECKLIST_ITEM_OPERATION,
  SET_TASK_PARENT_OPERATION,
] as const;

export type FieldRaw = string | number | null;

export type ContentEvent =
  | { readonly kind: 'tag'; readonly tagId: string; readonly added: boolean }
  | { readonly kind: 'field'; readonly fieldId: string; readonly before: FieldRaw; readonly after: FieldRaw }
  | { readonly kind: 'checklist'; readonly checklistId: string; readonly title: string }
  | { readonly kind: 'item_added'; readonly checklistId: string; readonly itemId: string; readonly text: string }
  | { readonly kind: 'item_updated'; readonly itemId: string; readonly before: ItemState; readonly after: ItemState }
  | { readonly kind: 'parent'; readonly before: string | null; readonly after: string | null };

export interface ItemState {
  readonly text: string;
  readonly done: boolean;
}

const Raw = z.union([z.string(), z.number(), z.null()]);
const TagPayload = z.object({ tagId: z.uuid() });
const FieldPayload = z.object({ fieldId: z.uuid(), type: z.string(), value: Raw, optionId: z.string().nullable().optional() });
const ChecklistPayload = z.object({ checklistId: z.uuid(), title: z.string() });
const AddedItemPayload = ChecklistPayload.extend({ itemId: z.uuid(), text: z.string() });
const UpdatedItemPayload = AddedItemPayload.extend({ done: z.boolean() });
const ParentPayload = z.object({ parentTaskId: z.uuid().nullable() });

function rawOf(payload: z.infer<typeof FieldPayload>): FieldRaw {
  return payload.type === 'dropdown' ? (payload.optionId ?? null) : payload.value;
}

export function contentEvent(operation: string, before: unknown, after: unknown): ContentEvent {
  switch (operation) {
    case ADD_TAG_OPERATION:
      return { kind: 'tag', tagId: TagPayload.parse(after).tagId, added: true };
    case REMOVE_TAG_OPERATION:
      return { kind: 'tag', tagId: TagPayload.parse(before).tagId, added: false };
    case SET_FIELD_VALUE_OPERATION: {
      const was = FieldPayload.parse(before);
      return { kind: 'field', fieldId: was.fieldId, before: rawOf(was), after: rawOf(FieldPayload.parse(after)) };
    }
    case CREATE_CHECKLIST_OPERATION: {
      const created = ChecklistPayload.parse(after);
      return { kind: 'checklist', checklistId: created.checklistId, title: created.title };
    }
    case ADD_CHECKLIST_ITEM_OPERATION: {
      const added = AddedItemPayload.parse(after);
      return { kind: 'item_added', checklistId: added.checklistId, itemId: added.itemId, text: added.text };
    }
    case UPDATE_CHECKLIST_ITEM_OPERATION: {
      const was = UpdatedItemPayload.parse(before);
      const now = UpdatedItemPayload.parse(after);
      return { kind: 'item_updated', itemId: now.itemId, before: { text: was.text, done: was.done }, after: { text: now.text, done: now.done } };
    }
    default:
      return { kind: 'parent', before: ParentPayload.parse(before).parentTaskId, after: ParentPayload.parse(after).parentTaskId };
  }
}

export interface ContentState {
  readonly tagIds: ReadonlySet<string>;
  readonly knownTagIds: ReadonlySet<string>;
  readonly editedTagIds: ReadonlySet<string>;
  readonly fields: ReadonlyMap<string, { readonly current: FieldRaw; readonly canSet: (value: FieldRaw) => boolean }>;
  readonly checklists: ReadonlyMap<string, { readonly title: string; readonly items: ReadonlyMap<string, ItemState> }>;
  readonly parent: { readonly current: string | null; readonly usable: ReadonlySet<string> };
}

export const EMPTY_CONTENT_STATE: ContentState = {
  tagIds: new Set(),
  knownTagIds: new Set(),
  editedTagIds: new Set(),
  fields: new Map(),
  checklists: new Map(),
  parent: { current: null, usable: new Set() },
};

export interface ContentPlan {
  readonly tagsRemove: readonly string[];
  readonly tagsAdd: readonly string[];
  readonly fields: readonly { readonly fieldId: string; readonly value: FieldRaw }[];
  readonly itemsDelete: readonly string[];
  readonly itemsRestore: readonly { readonly itemId: string; readonly text: string | null; readonly done: boolean | null }[];
  readonly checklistsDelete: readonly string[];
  readonly parent: { readonly parentTaskId: string | null } | null;
  readonly kept: number;
}

export function contentOps(plan: ContentPlan): number {
  return (
    plan.tagsRemove.length + plan.tagsAdd.length + plan.fields.length + plan.itemsDelete.length + plan.itemsRestore.length + plan.checklistsDelete.length + (plan.parent === null ? 0 : 1)
  );
}

function endsBy<Event, Key>(events: readonly Event[], key: (event: Event) => Key): Map<Key, { readonly first: Event; readonly last: Event }> {
  const groups = new Map<Key, { first: Event; last: Event }>();
  for (const event of events) {
    const known = groups.get(key(event));
    groups.set(key(event), { first: known?.first ?? event, last: event });
  }
  return groups;
}

export function planContentUndo(events: readonly ContentEvent[], state: ContentState): ContentPlan {
  const tagsRemove: string[] = [];
  const tagsAdd: string[] = [];
  const fields: { fieldId: string; value: FieldRaw }[] = [];
  const itemsDelete: string[] = [];
  const itemsRestore: { itemId: string; text: string | null; done: boolean | null }[] = [];
  const checklistsDelete: string[] = [];
  let parent: ContentPlan['parent'] = null;
  let kept = 0;

  for (const [tagId, { first, last }] of endsBy(
    events.filter((event) => event.kind === 'tag'),
    (event) => event.tagId,
  )) {
    const initial = !first.added;
    if (initial === last.added) continue;
    if (state.tagIds.has(tagId) !== last.added) kept += 1;
    else if (!initial) {
      tagsRemove.push(tagId);
      if (state.editedTagIds.has(tagId)) kept += 1;
    }
    else if (state.knownTagIds.has(tagId)) tagsAdd.push(tagId);
    else kept += 1;
  }

  for (const [fieldId, { first, last }] of endsBy(
    events.filter((event) => event.kind === 'field'),
    (event) => event.fieldId,
  )) {
    const field = state.fields.get(fieldId);
    if (first.before === last.after || field === undefined) continue;
    if (field.current !== last.after || !field.canSet(first.before)) kept += 1;
    else fields.push({ fieldId, value: first.before });
  }

  const itemNow = (itemId: string): ItemState | undefined =>
    [...state.checklists.values()].map((checklist) => checklist.items.get(itemId)).find((item) => item !== undefined);
  const updates = endsBy(
    events.filter((event) => event.kind === 'item_updated'),
    (event) => event.itemId,
  );
  const created = new Set<string>();
  for (const event of events) {
    if (event.kind !== 'item_added') continue;
    created.add(event.itemId);
    const current = itemNow(event.itemId);
    if (current === undefined) continue;
    const left = updates.get(event.itemId)?.last.after ?? { text: event.text, done: false };
    if (current.text === left.text && current.done === left.done) itemsDelete.push(event.itemId);
    else kept += 1;
  }
  for (const [itemId, { first, last }] of updates) {
    const current = itemNow(itemId);
    if (created.has(itemId) || current === undefined) continue;
    let text: string | null = null;
    let done: boolean | null = null;
    if (first.before.text !== last.after.text) {
      if (current.text === last.after.text) text = first.before.text;
      else kept += 1;
    }
    if (first.before.done !== last.after.done) {
      if (current.done === last.after.done) done = first.before.done;
      else kept += 1;
    }
    if (text !== null || done !== null) itemsRestore.push({ itemId, text, done });
  }

  for (const event of events) {
    if (event.kind !== 'checklist') continue;
    const checklist = state.checklists.get(event.checklistId);
    if (checklist === undefined) continue;
    const staying = [...checklist.items.keys()].filter((itemId) => !itemsDelete.includes(itemId));
    if (checklist.title === event.title && staying.length === 0) checklistsDelete.push(event.checklistId);
    else kept += 1;
  }

  const moves = endsBy(
    events.filter((event) => event.kind === 'parent'),
    () => 'parent',
  ).get('parent');
  if (moves !== undefined && moves.first.before !== moves.last.after) {
    if (state.parent.current !== moves.last.after) kept += 1;
    else if (moves.first.before === null || state.parent.usable.has(moves.first.before)) parent = { parentTaskId: moves.first.before };
    else kept += 1;
  }

  return { tagsRemove, tagsAdd, fields, itemsDelete, itemsRestore, checklistsDelete, parent, kept };
}

export function formerParentIds(activities: readonly { readonly operation: string; readonly before?: unknown }[]): string[] {
  const ids = activities
    .filter((entry) => entry.operation === SET_TASK_PARENT_OPERATION)
    .map((entry) => ParentPayload.parse(entry.before).parentTaskId);
  return [...new Set(ids.filter((id) => id !== null))];
}
