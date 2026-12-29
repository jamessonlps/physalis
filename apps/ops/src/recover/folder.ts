import { FolderDestination } from '@physalis/backup';
import type { BackupErrorCode } from '@physalis/contracts';
import { readdir } from 'node:fs/promises';
import { resolveBackupFolder } from '../backup-folder.ts';
import type { RecoverSource } from '../config.ts';
import { latestCompleteBackup, requestedBackup } from '../restore/pick-backup.ts';

export type LocatedRecoverSource =
  | { readonly kind: 'source'; readonly source: RecoverSource }
  | { readonly kind: 'ambiguous'; readonly subfolders: readonly string[] }
  | { readonly kind: 'failed'; readonly errorCode: BackupErrorCode };

async function hasBackup(dir: string, fileName: string | null): Promise<boolean> {
  let names: string[];
  try {
    names = (await new FolderDestination(dir).list()).map((object) => object.name);
  } catch {
    return false;
  }
  return (fileName === null ? latestCompleteBackup(names) : requestedBackup(names, fileName)) !== null;
}

async function folderInside(root: string, path: string): Promise<string | null> {
  try {
    return await resolveBackupFolder(root, path, { create: false });
  } catch {
    return null;
  }
}

async function subfoldersWithBackup(root: string, fileName: string | null): Promise<{ readonly name: string; readonly dir: string }[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
    .map((entry) => entry.name)
    .sort();
  const found: { name: string; dir: string }[] = [];
  for (const name of names) {
    const dir = await folderInside(root, name);
    if (dir !== null && (await hasBackup(dir, fileName))) found.push({ name, dir });
  }
  return found;
}

const folderSource = (folder: string): LocatedRecoverSource => ({ kind: 'source', source: { kind: 'folder', folder } });
const UNAVAILABLE: LocatedRecoverSource = { kind: 'failed', errorCode: 'folder_unavailable' };

export async function locateRecoverSource(source: RecoverSource, input: { readonly subfolder: string | null; readonly fileName: string | null }): Promise<LocatedRecoverSource> {
  if (source.kind === 's3') return { kind: 'source', source };
  const root = await folderInside(source.folder, '');
  if (root === null) return UNAVAILABLE;
  if (input.subfolder !== null) {
    const dir = await folderInside(root, input.subfolder);
    return dir === null ? UNAVAILABLE : folderSource(dir);
  }
  if (await hasBackup(root, input.fileName)) return folderSource(root);
  const found = await subfoldersWithBackup(root, input.fileName);
  if (found.length > 1) return { kind: 'ambiguous', subfolders: found.map((entry) => entry.name) };
  return folderSource(found[0]?.dir ?? root);
}
