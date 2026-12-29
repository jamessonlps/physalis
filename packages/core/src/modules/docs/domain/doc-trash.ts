import { DOC_ARCHIVED_CODE, notFound, TRASH_ERROR_CODES, TRASH_RETENTION_DAYS, validation } from '@physalis/contracts';
import { DomainFailure } from '../../../shared/domain/index.ts';

export const ARCHIVE_DOC_OPERATION = 'archive_doc';
export const DELETE_DOC_OPERATION = 'delete_doc';
export const RESTORE_DOC_FROM_TRASH_OPERATION = 'restore_doc_from_trash';
export const PURGE_DOC_OPERATION = 'purge_doc';
export const PURGE_TRASHED_DOC_OPERATION = 'purge_trashed_doc';

export interface DocLifecycleRow {
  readonly archivedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly expired: boolean;
}

function refuse(code: string): DomainFailure {
  return new DomainFailure(validation([{ path: ['doc'], code }]));
}

const DOC_NOT_FOUND = () => new DomainFailure(notFound('doc'));

export function planArchiveDoc<Row extends DocLifecycleRow>(found: Row | undefined): Row {
  if (found === undefined || found.deletedAt !== null) throw DOC_NOT_FOUND();
  if (found.archivedAt !== null) throw refuse(DOC_ARCHIVED_CODE);
  return found;
}

export function planDeleteDoc<Row extends DocLifecycleRow>(found: Row | undefined): Row {
  if (found === undefined || found.deletedAt !== null) throw DOC_NOT_FOUND();
  return found;
}

export function planRestoreDocFromTrash<Row extends DocLifecycleRow>(found: Row | undefined, locationAvailable: boolean): Row & { readonly deletedAt: Date } {
  if (found === undefined) throw DOC_NOT_FOUND();
  if (found.deletedAt === null || found.expired) throw refuse(TRASH_ERROR_CODES.notInTrash);
  if (!locationAvailable) throw refuse(TRASH_ERROR_CODES.locationArchived);
  return { ...found, deletedAt: found.deletedAt };
}

export function planPurgeTrashedDoc<Row extends DocLifecycleRow>(found: Row | undefined): Row {
  if (found === undefined) throw DOC_NOT_FOUND();
  if (found.deletedAt === null) throw refuse(TRASH_ERROR_CODES.notInTrash);
  return found;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function docTrashPurgeCutoff(now: Date): Date {
  return new Date(now.getTime() - TRASH_RETENTION_DAYS * DAY_MS);
}

export function docTrashDaysLeft(deletedAt: Date, now: Date): number {
  const left = Math.ceil((deletedAt.getTime() + TRASH_RETENTION_DAYS * DAY_MS - now.getTime()) / DAY_MS);
  return Math.min(TRASH_RETENTION_DAYS, Math.max(0, left));
}
