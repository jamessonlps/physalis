import { m } from '@physalis/i18n';
import type { ImportErrorCode } from '@physalis/contracts';

export function summarizeRetryAll(
  result: { imported: readonly string[]; asked: number } | null,
  knownFailed: number,
): { imported: number; failed: number } {
  if (result === null || result.asked === 0) return { imported: 0, failed: Math.max(1, knownFailed) };
  return { imported: result.imported.length, failed: result.asked - result.imported.length };
}

export function partialRetryTitle(imported: number, failed: number): string {
  return m.imports.partialRetryTitle({ imported, failed });
}

export const IMPORT_ERROR_TEXT: Record<ImportErrorCode, string> = {
  doc_too_large: m.imports.errDocTooLarge,
  description_too_large: m.imports.errDescriptionTooLarge,
  invalid_frontmatter: m.imports.errInvalidFrontmatter,
  unreadable: m.imports.errUnreadable,
  location_not_found: m.imports.errLocationNotFound,
  invalid_note: m.imports.errInvalidNote,
  quota_exhausted: m.imports.errQuotaExhausted,
  retry_failed: m.imports.errRetryFailed,
  other: m.imports.errOther,
};
