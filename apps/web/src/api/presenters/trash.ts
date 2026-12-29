import { m } from '@physalis/i18n';
import type { DeleteResult, RestoreFromTrashResult, PurgeResult } from '../endpoints/trash';

export const NOT_IN_TRASH_TEXT = m.trash.notInTrash;

export const LIST_GONE_TEXT = m.trash.listGone;

export const PARENT_IN_TRASH_TEXT = m.trash.parentInTrash;

export const DELETE_CONFLICT_TEXT = m.trash.deleteConflict;

export const DELETE_NOT_FOUND_TEXT = m.trash.deleteNotFound;

export function deleteRefusalText(result: Exclude<DeleteResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return DELETE_NOT_FOUND_TEXT;
    case 'conflict':
      return DELETE_CONFLICT_TEXT;
    case 'failed':
      return null;
  }
}

export function restoreFromTrashRefusalText(result: Exclude<RestoreFromTrashResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
    case 'not-in-trash':
      return NOT_IN_TRASH_TEXT;
    case 'list-gone':
      return LIST_GONE_TEXT;
    case 'parent-in-trash':
      return PARENT_IN_TRASH_TEXT;
    case 'failed':
      return null;
  }
}

export function purgeRefusalText(result: Exclude<PurgeResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
    case 'not-in-trash':
      return NOT_IN_TRASH_TEXT;
    case 'failed':
      return null;
  }
}
