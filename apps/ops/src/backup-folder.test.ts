import { BackupError, MasterKey } from '@physalis/backup';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { destinationOpener } from './adapters/context.ts';
import { resolveBackupFolder, SubfolderDestination } from './backup-folder.ts';

let sandbox: string;
let root: string;
let outside: string;
let local: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-subfolder-'));
  root = join(sandbox, 'root');
  outside = join(sandbox, 'outside');
  await mkdir(root);
  await mkdir(outside);
  local = join(sandbox, 'local.bin');
  await writeFile(local, randomBytes(2048));
});

afterEach(async () => {
  await chmod(root, 0o700);
  await rm(sandbox, { recursive: true, force: true });
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should have failed');
}

describe('[ops:backup-subfolder] the folder destination in the chosen subfolder', () => {
  it('[ops:backup-subfolder] the destinationOpener creates the subfolder (0700) and writes into it; lists, reads and deletes only what is in it', async () => {
    const destination = destinationOpener(MasterKey.fromBytes(randomBytes(32)), root)({ kind: 'folder', path: 'Physalis backups/2026' });
    const dir = join(root, 'Physalis backups', '2026');

    const put = await destination.put('physalis-test.bin', local);

    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect(await readdir(dir)).toEqual(['physalis-test.bin']);
    expect(await readdir(root)).toEqual(['Physalis backups']);
    expect(await readFile(join(dir, 'physalis-test.bin'))).toEqual(await readFile(local));
    expect(await destination.list()).toEqual([{ name: 'physalis-test.bin', sizeBytes: put.sizeBytes }]);
    expect((await destination.get('physalis-test.bin', join(sandbox, 'downloaded.bin'))).sha256).toBe(put.sha256);
    await destination.delete('physalis-test.bin');
    expect(await readdir(dir)).toEqual([]);
  });

  it('[ops:backup-subfolder] the empty path is the root itself, as before the subfolder', async () => {
    const destination = destinationOpener(MasterKey.fromBytes(randomBytes(32)), root)({ kind: 'folder', path: '' });

    await destination.put('physalis-root.bin', local);

    expect(await readdir(root)).toEqual(['physalis-root.bin']);
  });

  it('[ops:backup-subfolder] validation creates the subfolder that does not exist yet and approves the write', async () => {
    const destination = new SubfolderDestination(root, 'new/deep');

    expect(await destination.check()).toEqual({ ok: true });
    expect((await stat(join(root, 'new', 'deep'))).isDirectory()).toBe(true);
  });

  it('[ops:backup-subfolder] a path that escapes through a symbolic link gives folder_unavailable in the backup and in validation, without creating anything outside the root', async () => {
    await symlink(outside, join(root, 'escapes'));

    for (const path of ['escapes', 'escapes/new']) {
      const destination = destinationOpener(MasterKey.fromBytes(randomBytes(32)), root)({ kind: 'folder', path });
      const error = await rejection(destination.put('physalis-test.bin', local));
      expect(error).toBeInstanceOf(BackupError);
      expect(error).toMatchObject({ code: 'folder_unavailable' });
      expect(await destination.check()).toEqual({ ok: false, code: 'folder_unavailable' });
      await expect(destination.list()).rejects.toMatchObject({ code: 'folder_unavailable' });
    }
    expect(await readdir(outside)).toEqual([]);
  });

  it('[ops:backup-subfolder] the root that does not exist, the path that goes through a file and the folder without permission give folder_unavailable', async () => {
    await writeFile(join(root, 'file'), 'x');

    expect(await new SubfolderDestination(join(sandbox, 'no-root'), 'a').check()).toEqual({ ok: false, code: 'folder_unavailable' });
    expect(await new SubfolderDestination(root, 'file/sub').check()).toEqual({ ok: false, code: 'folder_unavailable' });
    expect(await new SubfolderDestination(root, 'file').check()).toEqual({ ok: false, code: 'folder_unavailable' });
    await chmod(root, 0o500);
    expect(await new SubfolderDestination(root, 'not-creates').check()).toEqual({ ok: false, code: 'folder_unavailable' });
  });

  it('[ops:backup-subfolder] without creating, the subfolder that does not exist is folder_unavailable; the one that exists comes back by the real path', async () => {
    await mkdir(join(root, 'exists'));
    await symlink(join(root, 'exists'), join(root, 'shortcut'));

    await expect(resolveBackupFolder(root, 'does-not-exist', { create: false })).rejects.toMatchObject({ code: 'folder_unavailable' });
    const real = await resolveBackupFolder(root, 'shortcut', { create: false });
    expect(real.endsWith(join('root', 'exists'))).toBe(true);
    expect((await readdir(root)).sort()).toEqual(['exists', 'shortcut']);
  });
});
