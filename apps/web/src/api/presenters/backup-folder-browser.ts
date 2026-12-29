import { m } from '@physalis/i18n';

import { backupFolderFailureOf } from './backup';

export const FOLDER_BROWSER_TEXT = {
  noRoot: m.backup.folderNoRoot,
  notFound: m.backup.folderNotFound,
  unreadable: m.backup.folderUnreadable,
} as const;

export function folderBrowserMessage(error: unknown): string {
  const failure = backupFolderFailureOf(error);
  if (failure.reason === 'not-found') return FOLDER_BROWSER_TEXT.notFound;
  if (failure.reason === 'unreadable') return FOLDER_BROWSER_TEXT.unreadable;
  return m.backup.folderOpenFailed({ traceId: failure.traceId });
}
