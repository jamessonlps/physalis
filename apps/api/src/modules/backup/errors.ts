import type { BackupFolderErrorCode } from '@physalis/contracts';
import type { ErrorMapper, ErrorMapping } from '../../platform/http/errors.ts';
import { BackupFolderFailure } from './folder-browser.ts';

export function backupFolderMapping(code: BackupFolderErrorCode): ErrorMapping {
  switch (code) {
    case 'folder_not_found':
      return { status: 404, code: 'not_found', message: 'The folder does not exist inside the backups root.', details: { issues: [{ path: ['query', 'path'], code }] } };
    case 'folder_browser_unavailable':
      return { status: 503, code: 'unavailable', message: 'The backups root is not mounted in this installation.', details: { issues: [{ path: ['query', 'path'], code }] } };
    case 'folder_unreadable':
      return { status: 409, code: 'conflict', message: 'The folder could not be read.', details: { issues: [{ path: ['query', 'path'], code }] } };
    case 'not_a_folder':
      return {
        status: 422,
        code: 'validation',
        message: 'The chosen path exists, but it is not a folder inside the backups root.',
        details: { issues: [{ path: ['body', 'path'], code }] },
      };
  }
}

export const backupErrorMapper: ErrorMapper = (error) => (error instanceof BackupFolderFailure ? backupFolderMapping(error.code) : null);
