import { m } from '@physalis/i18n';
import type { ArchiveDocResult, DeleteDocResult, PurgeDocResult, RestoreDocFromTrashResult } from '../endpoints/doc-trash';

export const DOC_GONE_TEXT = m.trash.docGone;
export const DOC_ALREADY_ARCHIVED_TEXT = m.trash.docAlreadyArchived;
export const DOC_NOT_IN_TRASH_TEXT = m.trash.docNotInTrash;
export const DOC_LOCATION_ARCHIVED_TEXT = m.trash.docLocationArchivedRestore;

export function archiveDocRefusalText(result: Exclude<ArchiveDocResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return DOC_GONE_TEXT;
    case 'already-archived':
      return DOC_ALREADY_ARCHIVED_TEXT;
    case 'failed':
      return null;
  }
}

export function deleteDocRefusalText(result: Exclude<DeleteDocResult, { ok: true }>): string | null {
  return result.reason === 'not-found' ? DOC_GONE_TEXT : null;
}

export function restoreDocFromTrashRefusalText(result: Exclude<RestoreDocFromTrashResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
    case 'not-in-trash':
      return DOC_NOT_IN_TRASH_TEXT;
    case 'location-archived':
      return DOC_LOCATION_ARCHIVED_TEXT;
    case 'failed':
      return null;
  }
}

export function purgeDocRefusalText(result: Exclude<PurgeDocResult, { ok: true }>): string | null {
  return result.reason === 'failed' ? null : DOC_NOT_IN_TRASH_TEXT;
}
