import type { TrashedDocItem, TrashItem } from '@physalis/ui';

import type { ArchiveDocResult, DeleteDocResult, PurgeDocResult, RestoreDocFromTrashResult } from '../../api/endpoints/doc-trash';
import { pathText } from '../../api/presenters/paths';
import type { AppState, DocRecord } from './engine/types';
import { actorOf, locationPath } from './selectors/base';
import { daysLeftOf, isExpired, trashItemsOf, type TrashedRecord } from './trash-sim';

export interface DocTrashOutcome<T> {
  state: AppState;
  result: T;
}

function whereIs(state: AppState, ref: string): 'active' | 'archived' | 'trash' | null {
  if (state.docs.some((doc) => doc.id === ref)) return 'active';
  if (state.archivedDocs.some((entry) => entry.doc.id === ref)) return 'archived';
  if (state.trashedDocs.some((entry) => entry.doc.id === ref && !isExpired(entry, state.now))) return 'trash';
  return null;
}

export function archiveDocIn(state: AppState, ref: string): DocTrashOutcome<ArchiveDocResult> {
  const where = whereIs(state, ref);
  if (where === 'archived') return { state, result: { ok: false, reason: 'already-archived' } };
  const doc = state.docs.find((item) => item.id === ref);
  if (where !== 'active' || doc === undefined) return { state, result: { ok: false, reason: 'not-found' } };
  return {
    state: {
      ...state,
      docs: state.docs.filter((item) => item.id !== ref),
      archivedDocs: [...state.archivedDocs, { doc, archivedAt: state.now, archivedBy: state.currentActorId }],
    },
    result: { ok: true, ref, revision: 2, archivedAt: state.now },
  };
}

export function deleteDocIn(state: AppState, ref: string): DocTrashOutcome<DeleteDocResult> {
  const active = state.docs.find((item) => item.id === ref);
  const archived = state.archivedDocs.find((entry) => entry.doc.id === ref);
  const doc: DocRecord | undefined = active ?? archived?.doc;
  if (doc === undefined) return { state, result: { ok: false, reason: 'not-found' } };
  return {
    state: {
      ...state,
      docs: state.docs.filter((item) => item.id !== ref),
      archivedDocs: state.archivedDocs.filter((entry) => entry.doc.id !== ref),
      trashedDocs: [
        ...state.trashedDocs,
        { doc, deletedAt: state.now, deletedBy: state.currentActorId, archived: archived ? { archivedAt: archived.archivedAt, archivedBy: archived.archivedBy } : null },
      ],
    },
    result: { ok: true, ref, revision: 2, deletedAt: state.now },
  };
}

export function restoreDocFromTrashIn(state: AppState, ref: string): DocTrashOutcome<RestoreDocFromTrashResult> {
  const where = whereIs(state, ref);
  if (where === null) return { state, result: { ok: false, reason: 'not-found' } };
  const entry = state.trashedDocs.find((item) => item.doc.id === ref);
  if (where !== 'trash' || entry === undefined) return { state, result: { ok: false, reason: 'not-in-trash' } };
  if (locationPath(state, entry.doc.location).length === 0) return { state, result: { ok: false, reason: 'location-archived' } };
  const trashedDocs = state.trashedDocs.filter((item) => item.doc.id !== ref);
  const next: AppState = entry.archived
    ? { ...state, trashedDocs, archivedDocs: [...state.archivedDocs, { doc: entry.doc, ...entry.archived }] }
    : { ...state, trashedDocs, docs: [...state.docs, entry.doc] };
  return { state: next, result: { ok: true, ref, revision: 3 } };
}

export function purgeDocIn(state: AppState, ref: string): DocTrashOutcome<PurgeDocResult> {
  const where = whereIs(state, ref);
  if (where === null) return { state, result: { ok: false, reason: 'not-found' } };
  if (where !== 'trash') return { state, result: { ok: false, reason: 'not-in-trash' } };
  return {
    state: {
      ...state,
      trashedDocs: state.trashedDocs.filter((item) => item.doc.id !== ref),
      attachments: state.attachments.filter((attachment) => !(attachment.owner.kind === 'doc' && attachment.owner.id === ref)),
    },
    result: { ok: true, ref },
  };
}

export function trashedDocItemsOf(state: AppState): TrashedDocItem[] {
  return state.trashedDocs
    .filter((entry) => !isExpired(entry, state.now))
    .map((entry) => ({
      kind: 'doc',
      id: entry.doc.id,
      title: entry.doc.title,
      location: pathText(locationPath(state, entry.doc.location)),
      deletedAt: entry.deletedAt,
      deletedBy: actorOf(state, entry.deletedBy),
      daysLeft: daysLeftOf(entry, state.now),
      archived: entry.archived !== null,
    }));
}

export function trashListOf(state: AppState, trashed: readonly TrashedRecord[]): TrashItem[] {
  return [...trashItemsOf(state, trashed), ...trashedDocItemsOf(state)].sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
}
