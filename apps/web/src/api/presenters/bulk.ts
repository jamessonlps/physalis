import { m } from '@physalis/i18n';
import type { BulkSkipped } from '../endpoints/bulk';

const SKIPPED_PHRASES: Record<BulkSkipped['reason'], (p: { refs: string; count: number }) => string> = {
  conflict: m.organize.skippedConflict,
  'not-found': m.organize.skippedNotFound,
  'start-after-due': m.organize.skippedStartAfterDue,
};

export function bulkSkippedText(skipped: readonly BulkSkipped[]): string {
  const reasons: BulkSkipped['reason'][] = ['conflict', 'not-found', 'start-after-due'];
  return reasons
    .flatMap((reason) => {
      const refs = skipped.filter((item) => item.reason === reason).map((item) => item.ref);
      return refs.length === 0 ? [] : [SKIPPED_PHRASES[reason]({ refs: refs.join(', '), count: refs.length })];
    })
    .join(' ');
}

export function bulkKeptText(kept: number): string {
  if (kept === 0) return '';
  return m.organize.kept({ count: kept });
}

export function bulkOccurrencesText(occurrences: number): string {
  return occurrences === 0 ? '' : m.organize.occurrencesKept;
}
