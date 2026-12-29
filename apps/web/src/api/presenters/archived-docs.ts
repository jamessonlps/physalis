import { m } from '@physalis/i18n';
import type { RestoreDocResult } from '../endpoints/archived-docs';

export function restoreDocRefusalText(result: Exclude<RestoreDocResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return m.trash.docRestoreNotFound;
    case 'not-archived':
      return m.trash.docRestoreNotArchived;
    case 'location-archived':
      return m.trash.docLocationArchived;
    case 'failed':
      return null;
  }
}
