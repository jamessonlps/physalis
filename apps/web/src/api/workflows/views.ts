import { fieldIdOf, resolveColumns, sameOptions, copyName, type ViewKind, type ListViewOptions, type CustomFieldDef, type SavedView } from '@physalis/ui';
import { ORIGIN_VIEW_NAMES_BY_LOCALE, View, DeleteViewResponse, type CreateViewInput, type UpdateViewInput, type SaveOriginViewInput } from '@physalis/contracts';
import { locale } from '@physalis/i18n';

import type { ViewDrafts } from '../browser-state/view-drafts';
import type { ApiClient } from '../core/client';
import { isApiError, writeFailureOf } from '../core/errors';
import { workspacePath } from '../core/paths';
import { toSavedView, toViewOptions, type ViewEntry, type ViewEntries, type ViewActionResult } from '../mappers/views';
import { viewColumns } from './fields';

export const ORIGIN_VIEW_IDS: Record<ViewKind, string> = { list: 'list', board: 'board' };

export function effectiveOptions(options: ListViewOptions, fields: readonly CustomFieldDef[]): ListViewOptions {
  const grouped = fieldIdOf(options.groupBy);
  const groupable = grouped === null || fields.some((field) => field.id === grouped && field.type === 'dropdown');
  return {
    ...options,
    columns: resolveColumns(options.columns, fields),
    cardFieldIds: options.cardFieldIds.filter((id) => fields.some((field) => field.id === id)),
    groupBy: groupable ? options.groupBy : 'status',
  };
}

export function virtualOrigin(kind: ViewKind, fields: readonly CustomFieldDef[], base: ListViewOptions): ViewEntry {
  return {
    view: {
      id: ORIGIN_VIEW_IDS[kind],
      name: ORIGIN_VIEW_NAMES_BY_LOCALE[locale][kind],
      kind,
      builtIn: true,
      options: { ...base, columns: viewColumns(null, fields, base.columns) },
    },
    remote: null,
  };
}

export function buildViewEntries(rows: readonly View[] | null, fields: readonly CustomFieldDef[], base: ListViewOptions): ViewEntries {
  const stored = rows ?? [];
  const effective = (entry: ViewEntry): ViewEntry => ({ ...entry, view: { ...entry.view, options: effectiveOptions(entry.view.options, fields) } });
  const origin = (kind: ViewKind): ViewEntry => {
    const row = stored.find((view) => view.builtIn && view.kind === kind);
    if (row === undefined) return effective(virtualOrigin(kind, fields, base));
    return effective({ view: { ...toSavedView(row), id: ORIGIN_VIEW_IDS[kind] }, remote: { id: row.id, revision: row.revision } });
  };
  const origins = { list: origin('list'), board: origin('board') };
  const others = stored
    .filter((view) => !view.builtIn)
    .map((view) => effective({ view: toSavedView(view), remote: { id: view.id, revision: view.revision } }));
  return { origins, all: [origins.board, origins.list, ...others] };
}

export interface ViewState {
  views: SavedView[];
  entry: ViewEntry;
  options: ListViewOptions;
  dirty: boolean;
}

export function resolveViewState(input: {
  entries: ViewEntries;
  entry: ViewEntry;
  draft: ListViewOptions | undefined;
  fields: readonly CustomFieldDef[];
}): ViewState {
  const { entries, entry, draft, fields } = input;
  const options = draft === undefined ? entry.view.options : effectiveOptions(draft, fields);
  return { views: entries.all.map((item) => item.view), entry, options, dirty: draft !== undefined && !sameOptions(options, entry.view.options) };
}

export type ViewWrite =
  | { kind: 'create'; viewKind: ViewKind; name: string; options: ListViewOptions }
  | { kind: 'update'; viewId: string; expectedRevision: number; name: string | null; options: ListViewOptions | null }
  | { kind: 'save-origin'; viewKind: ViewKind; expectedRevision: number | null; options: ListViewOptions }
  | { kind: 'delete'; viewId: string };

export interface ViewAction {
  write: ViewWrite;
  dropDraftOf: string | null;
}

export function planSave(entry: ViewEntry, options: ListViewOptions): ViewAction | null {
  if (entry.view.builtIn) {
    return { write: { kind: 'save-origin', viewKind: entry.view.kind, expectedRevision: entry.remote?.revision ?? null, options }, dropDraftOf: entry.view.id };
  }
  if (entry.remote === null) return null;
  return { write: { kind: 'update', viewId: entry.remote.id, expectedRevision: entry.remote.revision, name: null, options }, dropDraftOf: entry.view.id };
}

export function planSaveAsNew(entry: ViewEntry, name: string, options: ListViewOptions): ViewAction {
  return { write: { kind: 'create', viewKind: entry.view.kind, name, options }, dropDraftOf: entry.view.id };
}

export function planCreate(kind: ViewKind, name: string, fields: readonly CustomFieldDef[], base: ListViewOptions): ViewAction {
  return { write: { kind: 'create', viewKind: kind, name, options: virtualOrigin(kind, fields, base).view.options }, dropDraftOf: null };
}

export function planDuplicate(entry: ViewEntry, entries: ViewEntries, options: ListViewOptions): ViewAction {
  return {
    write: { kind: 'create', viewKind: entry.view.kind, name: copyName(entry.view.name, entries.all.map((item) => item.view.name)), options },
    dropDraftOf: null,
  };
}

export function planRename(entry: ViewEntry, name: string): ViewAction | null {
  if (entry.view.builtIn || entry.remote === null) return null;
  return { write: { kind: 'update', viewId: entry.remote.id, expectedRevision: entry.remote.revision, name, options: null }, dropDraftOf: null };
}

export function planDelete(entry: ViewEntry): ViewAction | null {
  if (entry.view.builtIn || entry.remote === null) return null;
  return { write: { kind: 'delete', viewId: entry.remote.id }, dropDraftOf: entry.view.id };
}

export async function performViewWrite(client: ApiClient, workspaceId: string, listId: string, write: ViewWrite): Promise<View | null> {
  switch (write.kind) {
    case 'create': {
      const body: CreateViewInput = { kind: write.viewKind, name: write.name, options: toViewOptions(write.options) };
      return client.write({ method: 'POST', path: workspacePath(workspaceId, 'lists', listId, 'views'), body, schema: View });
    }
    case 'update': {
      const body: UpdateViewInput = {
        expectedRevision: write.expectedRevision,
        ...(write.name === null ? {} : { name: write.name }),
        ...(write.options === null ? {} : { options: toViewOptions(write.options) }),
      };
      return client.write({ method: 'PATCH', path: workspacePath(workspaceId, 'lists', listId, 'views', write.viewId), body, schema: View });
    }
    case 'save-origin': {
      const body: SaveOriginViewInput = { kind: write.viewKind, expectedRevision: write.expectedRevision, options: toViewOptions(write.options) };
      return client.write({ method: 'PUT', path: workspacePath(workspaceId, 'lists', listId, 'origin-views'), body, schema: View });
    }
    case 'delete': {
      await client.write({
        method: 'DELETE',
        path: workspacePath(workspaceId, 'lists', listId, 'views', write.viewId),
        schema: DeleteViewResponse,
      });
      return null;
    }
  }
}

export interface ViewActionContext {
  client: ApiClient;
  workspaceId: string;
  listId: string;
  drafts: ViewDrafts;
  reload: () => Promise<unknown>;
}

export async function runViewAction(context: ViewActionContext, action: ViewAction): Promise<ViewActionResult> {
  const { client, workspaceId, listId, drafts, reload } = context;
  try {
    const written = await performViewWrite(client, workspaceId, listId, action.write);
    if (action.dropDraftOf !== null) drafts.discard(listId, action.dropDraftOf);
    await reload();
    return { ok: true, created: action.write.kind === 'create' && written !== null ? toSavedView(written) : null };
  } catch (error) {
    await reload();
    if (isApiError(error) && error.kind === 'conflict' && error.reason === 'revision') return { ok: false, reason: 'conflict' };
    return { ok: false, ...writeFailureOf(error) };
  }
}

export const NO_SUCH_VIEW: ViewActionResult = { ok: false, reason: 'not-found' };
