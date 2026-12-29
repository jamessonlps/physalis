import { m } from '@physalis/i18n';
import type { ArchiveResult, RestoreResult } from '../endpoints/archive';

export function archiveRefusalText(result: Exclude<ArchiveResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return m.trash.archiveNotFound;
    case 'already-archived':
      return m.trash.archiveAlready;
    case 'conflict':
      return m.trash.archiveConflict;
    case 'failed':
      return null;
  }
}

export function restoreRefusalText(result: Exclude<RestoreResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return m.trash.restoreNotFound;
    case 'not-archived':
      return m.trash.restoreNotArchived;
    case 'parent-archived':
      return m.trash.restoreParentArchived;
    case 'failed':
      return null;
  }
}
