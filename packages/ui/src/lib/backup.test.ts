import { describe, expect, it } from 'vitest';

import {
  BACKUP_FORM_FIELDS,
  BACKUP_REASON_TEXT,
  backupErrorText,
  backupFieldError,
  backupFolderLabel,
  backupValidationText,
  checkNewFolderName,
  folderCrumbs,
  folderRootName,
  isKnownBackupErrorCode,
  joinFolderPath,
  mainBackupReason,
  type BackupValidation,
} from '#lib/backup';

const validation = (patch: Partial<BackupValidation>): BackupValidation => ({
  status: 'failed',
  requestedAt: null,
  validatedAt: null,
  errorCode: null,
  ...patch,
});

describe('backup in the interface', () => {
  it('a known code becomes its phrase and an unknown one becomes the generic phrase with the code, never the code alone', () => {
    expect(isKnownBackupErrorCode('bucket_not_found')).toBe(true);
    expect(backupErrorText('bucket_not_found')).toContain("bucket doesn't exist");
    expect(isKnownBackupErrorCode('backup_not_found')).toBe(true);
    expect(backupErrorText('backup_not_found')).toBe("The backup file wasn't found at the destination. Check that it wasn't deleted or moved.");
    expect(isKnownBackupErrorCode('does_not_exist')).toBe(false);
    expect(backupErrorText('does_not_exist')).toBe("Couldn't finish. Code: does_not_exist");
    expect(isKnownBackupErrorCode('toString')).toBe(false);
  });

  it('each reason of the notice has a phrase ending in a period', () => {
    for (const text of Object.values(BACKUP_REASON_TEXT)) expect(text).toMatch(/\.$/);
    expect(Object.keys(BACKUP_REASON_TEXT)).toHaveLength(8);
  });

  it('the validation phrase follows the state: never requested, pending, ok or the failure code', () => {
    expect(backupValidationText(validation({ status: 'never' }))).toBe("Access to the destination hasn't been validated yet.");
    expect(backupValidationText(validation({ status: 'pending' }))).toBe('Validating…');
    expect(backupValidationText(validation({ status: 'ok' }))).toBe('Access to the destination is validated.');
    expect(backupValidationText(validation({ errorCode: 'access_denied' }))).toContain('permission');
    expect(backupValidationText(validation({ errorCode: null }))).toBe('The validation failed.');
  });

  it('every form field has an error phrase, and the required secret explains why', () => {
    for (const field of BACKUP_FORM_FIELDS) expect(backupFieldError(field, 'invalid').length).toBeGreaterThan(10);
    expect(backupFieldError('secretAccessKey', 'required')).toContain('Enter the secret again');
    expect(backupFieldError('secretAccessKey', 'invalid')).not.toBe(backupFieldError('secretAccessKey', 'required'));
  });

  it('the main reason is the first of the list and the others are counted', () => {
    expect(mainBackupReason([])).toBeNull();
    expect(mainBackupReason(['backup_overdue', 'service_stopped', 'no_restore_drill_yet'])).toEqual({ reason: 'backup_overdue', others: 2 });
  });

  it('[ui:backup-folder-name] the name of the new subfolder rejects a slash, "..", a leading dot, and long names and paths, and returns the whole path when valid', () => {
    expect(checkNewFolderName('', 'My backups')).toEqual({ ok: true, path: 'My backups' });
    expect(checkNewFolderName('Home/Notes', '  2026  ')).toEqual({ ok: true, path: 'Home/Notes/2026' });
    expect(checkNewFolderName('', 'v1.2')).toEqual({ ok: true, path: 'v1.2' });
    expect(checkNewFolderName('', 'cafe\u0301')).toEqual({ ok: true, path: 'caf\u00e9' });

    const refused = (parent: string, name: string): string => {
      const result = checkNewFolderName(parent, name);
      if (result.ok) throw new Error(`the name "${name}" should have been refused`);
      return result.error;
    };
    expect(refused('', '')).toBe('Enter the subfolder name.');
    expect(refused('', '   ')).toBe('Enter the subfolder name.');
    expect(refused('', 'a/b')).toContain('slashes');
    expect(refused('', 'a\\b')).toContain('slashes');
    expect(refused('', '/')).toContain('slashes');
    expect(refused('', '..')).toBe("The name can't contain two periods in a row.");
    expect(refused('', 'a..b')).toBe("The name can't contain two periods in a row.");
    expect(refused('', '.hidden')).toBe("The name can't start with a period.");
    expect(refused('', '.')).toBe("The name can't start with a period.");
    expect(refused('', 'a\u0000b')).toContain("characters a folder doesn't accept");
    expect(refused('', 'a\nb')).toContain("characters a folder doesn't accept");
    expect(refused('', 'a\u007fb')).toContain("characters a folder doesn't accept");

    expect(checkNewFolderName('', 'a'.repeat(100))).toEqual({ ok: true, path: 'a'.repeat(100) });
    expect(refused('', 'a'.repeat(101))).toBe('The name can be up to 100 characters.');

    const parent = 'p'.repeat(100);
    expect(checkNewFolderName(parent, 'n'.repeat(99))).toEqual({ ok: true, path: `${parent}/${'n'.repeat(99)}` });
    expect(refused(parent, 'n'.repeat(100))).toBe('The whole path can be up to 200 characters. Use a shorter name.');
    expect(joinFolderPath('', 'a')).toBe('a');
    expect(joinFolderPath('a/b', 'c')).toBe('a/b/c');
  });

  it('[ui:backup-folder-label] the text of the chosen folder shows root and subfolder, "Root folder" for the empty path, and only the subfolder with no root label', () => {
    expect(backupFolderLabel('/Users/ana/Physalis/backups', '')).toBe('Root folder');
    expect(backupFolderLabel('/Users/ana/Physalis/backups', 'Home/2026')).toBe('/Users/ana/Physalis/backups/Home/2026');
    expect(backupFolderLabel('/Users/ana/Physalis/backups/', 'Home')).toBe('/Users/ana/Physalis/backups/Home');
    expect(backupFolderLabel('C:\\Users\\ana\\backups\\', 'Home')).toBe('C:\\Users\\ana\\backups/Home');
    expect(backupFolderLabel(null, '')).toBe('Root folder');
    expect(backupFolderLabel(null, 'Home/2026')).toBe('Home/2026');
  });

  it('the trail has one step per folder of the path, each with the path up to there, and the root takes the name of the last folder of the label', () => {
    expect(folderCrumbs('')).toEqual([]);
    expect(folderCrumbs('Home/Notes/2026')).toEqual([
      { name: 'Home', path: 'Home' },
      { name: 'Notes', path: 'Home/Notes' },
      { name: '2026', path: 'Home/Notes/2026' },
    ]);
    expect(folderRootName('/Users/ana/Physalis/backups')).toBe('backups');
    expect(folderRootName('/Users/ana/Physalis/backups/')).toBe('backups');
    expect(folderRootName('C:\\Users\\ana\\backups')).toBe('backups');
    expect(folderRootName('/')).toBe('Root folder');
    expect(folderRootName(null)).toBe('Root folder');
  });
});
