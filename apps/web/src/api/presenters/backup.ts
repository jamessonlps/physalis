import { BACKUP_FORM_FIELDS, type BackupFormField } from '@physalis/ui';

import { isApiError, writeFailureOf, type WriteFailure } from '../core/errors';
import { hasIssueCode } from '../endpoints/backup';

export type BackupFolderFailure = { reason: 'not-found' } | { reason: 'unreadable' } | { reason: 'failed'; traceId: string | null };

export function backupFolderFailureOf(error: unknown): BackupFolderFailure {
  if (isApiError(error)) {
    if (error.kind === 'not-found' && hasIssueCode(error, 'folder_not_found')) return { reason: 'not-found' };
    if (error.kind === 'conflict' && hasIssueCode(error, 'folder_unreadable')) return { reason: 'unreadable' };
    return { reason: 'failed', traceId: error.traceId };
  }
  return { reason: 'failed', traceId: null };
}

function isFormField(value: unknown): value is BackupFormField {
  return BACKUP_FORM_FIELDS.some((field) => field === value);
}

export interface BackupFieldIssue {
  field: BackupFormField;
  code: string;
}

export type BackupSaveFailure =
  | { reason: 'service-unavailable' }
  | { reason: 'not-a-folder' }
  | { reason: 'invalid'; issues: BackupFieldIssue[] }
  | WriteFailure;

export function backupSaveFailureOf(error: unknown): BackupSaveFailure {
  if (isApiError(error)) {
    if (error.kind === 'conflict' && error.reason === 'backup_service_unavailable') return { reason: 'service-unavailable' };
    if (error.kind === 'validation') {
      if (error.issues.some((issue) => issue.code === 'not_a_folder' && issue.path[0] === 'body' && issue.path[1] === 'path')) return { reason: 'not-a-folder' };
      const issues = error.issues.flatMap((issue) => {
        const [field] = issue.path;
        return isFormField(field) ? [{ field, code: issue.code }] : [];
      });
      if (issues.length > 0) return { reason: 'invalid', issues };
    }
  }
  return writeFailureOf(error);
}
