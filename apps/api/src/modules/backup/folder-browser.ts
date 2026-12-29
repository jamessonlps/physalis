import { BACKUP_FOLDER_LIST_MAX, BackupFolderPath, type BackupFolderEntry, type BackupFolderErrorCode } from '@physalis/contracts';
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { BackupFolderBrowser } from '../../platform/deps.ts';

export class BackupFolderFailure extends Error {
  override readonly name = 'BackupFolderFailure';
  readonly code: BackupFolderErrorCode;

  constructor(code: BackupFolderErrorCode) {
    super(`backup folder browser: ${code}`);
    this.code = code;
  }
}

export interface BackupFolderBrowserConfig {
  readonly root: string;
  readonly rootLabel: string;
}

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

function parentOf(path: string): string | null {
  if (path === '') return null;
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

async function probe(root: string, candidate: string): Promise<'absent' | 'folder' | 'other'> {
  let real: string;
  let folder: boolean;
  try {
    real = await realpath(candidate);
    folder = (await stat(real)).isDirectory();
  } catch {
    return (await exists(candidate)) ? 'other' : 'absent';
  }
  if (!inside(root, real)) return 'other';
  return folder ? 'folder' : 'other';
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isFolderInside(root: string, dir: string, entry: Dirent): Promise<boolean> {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  return (await probe(root, join(dir, entry.name))) === 'folder';
}

export function createBackupFolderBrowser(config: BackupFolderBrowserConfig): BackupFolderBrowser {
  async function realRoot(): Promise<string> {
    try {
      return await realpath(config.root);
    } catch {
      throw new BackupFolderFailure('folder_browser_unavailable');
    }
  }

  return {
    rootLabel: config.rootLabel,

    async list(path) {
      const root = await realRoot();
      if ((await probe(root, join(root, path))) !== 'folder') throw new BackupFolderFailure('folder_not_found');
      const dir = await realpath(join(root, path));
      let dirents: Dirent[];
      try {
        dirents = await readdir(dir, { withFileTypes: true });
      } catch {
        throw new BackupFolderFailure('folder_unreadable');
      }
      const entries: BackupFolderEntry[] = [];
      for (const entry of dirents) {
        if (entry.name.startsWith('.')) continue;
        const child = BackupFolderPath.safeParse(path === '' ? entry.name : `${path}/${entry.name}`);
        if (!child.success || !(await isFolderInside(root, dir, entry))) continue;
        entries.push({ name: entry.name.normalize('NFC'), path: child.data });
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
      return { path, parent: parentOf(path), entries: entries.slice(0, BACKUP_FOLDER_LIST_MAX), truncated: entries.length > BACKUP_FOLDER_LIST_MAX };
    },

    async inspect(path) {
      const root = await realRoot();
      const segments = path === '' ? [] : path.split('/');
      for (let depth = segments.length; depth > 0; depth -= 1) {
        const state = await probe(root, join(root, ...segments.slice(0, depth)));
        if (state === 'absent') continue;
        if (state === 'other') return 'not_folder';
        return depth === segments.length ? 'folder' : 'missing';
      }
      return segments.length === 0 ? 'folder' : 'missing';
    },
  };
}
