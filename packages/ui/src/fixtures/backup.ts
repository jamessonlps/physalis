import type { FolderListing } from '#lib/backup';

export const BACKUP_ROOT_LABEL = '/Users/ana/Physalis/backups';

export const ROOT_LISTING: FolderListing = {
  path: '',
  parent: null,
  entries: [
    { name: 'Home', path: 'Home' },
    { name: 'Google Drive', path: 'Google Drive' },
    { name: 'Physalis', path: 'Physalis' },
    { name: 'Work', path: 'Work' },
  ],
  truncated: false,
};

export const NESTED_LISTING: FolderListing = {
  path: 'Google Drive/Physalis',
  parent: 'Google Drive',
  entries: [
    { name: '2026', path: 'Google Drive/Physalis/2026' },
    { name: 'Daily', path: 'Google Drive/Physalis/Daily' },
    { name: 'Before the migration', path: 'Google Drive/Physalis/Before the migration' },
  ],
  truncated: false,
};

export const EMPTY_LISTING: FolderListing = { path: 'Home', parent: '', entries: [], truncated: false };

export const MANY_LISTING: FolderListing = {
  path: '',
  parent: null,
  entries: Array.from({ length: 500 }, (_, index) => {
    const name = `Backup ${String(index + 1).padStart(3, '0')}`;
    return { name, path: name };
  }),
  truncated: true,
};
