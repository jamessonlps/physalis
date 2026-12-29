import { createHash, randomBytes } from 'node:crypto';
import { appendFile, chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackupError, FolderDestination, NODE_FILE_SYSTEM } from './index.ts';
import type { FolderFileSystem } from './index.ts';
import { checkFailure } from './destination.ts';
import { writeFileFrom } from './chunks.ts';

let root: string;
let target: string;
let local: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'physalis-backup-folder-'));
  target = join(root, 'destination');
  local = join(root, 'local');
  await mkdir(target);
  await mkdir(local);
});

afterEach(async () => {
  await chmod(target, 0o700).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const NAME = 'physalis-daily-20261110T030000Z-a1b2.phsbk';

async function localFile(bytes: Buffer = randomBytes(200_000)): Promise<{ path: string; sha256: string; bytes: Buffer }> {
  const path = join(local, `file-${randomBytes(3).toString('hex')}`);
  await writeFile(path, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes };
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`simulated failure ${code}`), { code });
}

function fileSystem(overrides: Partial<FolderFileSystem>): FolderFileSystem {
  return { ...NODE_FILE_SYSTEM, ...overrides };
}

describe('FolderDestination', () => {
  it('writes, lists, reads and deletes', async () => {
    const destination = new FolderDestination(target);
    const file = await localFile();
    await expect(destination.put(NAME, file.path)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
    expect((await readFile(join(target, NAME))).equals(file.bytes)).toBe(true);
    expect((await stat(join(target, NAME))).mode & 0o777).toBe(0o600);
    await mkdir(join(target, 'subfolder'));
    expect(await destination.list()).toEqual([{ name: NAME, sizeBytes: file.bytes.length }]);

    const output = join(local, 'read');
    await expect(destination.get(NAME, output)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
    expect((await readFile(output)).equals(file.bytes)).toBe(true);

    await destination.delete(NAME);
    await destination.delete(NAME);
    expect(await destination.list()).toEqual([]);
  });

  it('rejects a name with a path, hidden, or partial', async () => {
    const destination = new FolderDestination(target);
    const file = await localFile();
    for (const name of ['../outside', 'a/b', '.hidden', `${NAME}.partial`, '', 'x'.repeat(256)]) {
      await expect(destination.put(name, file.path)).rejects.toThrow(RangeError);
      await expect(destination.get(name, join(local, 'x'))).rejects.toThrow(RangeError);
      await expect(destination.delete(name)).rejects.toThrow(RangeError);
    }
  });

  it('[backup:folder-atomic-write] during the write, list does not show the file', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let renaming: () => void = () => undefined;
    const reachedRename = new Promise<void>((resolve) => {
      renaming = resolve;
    });
    const destination = new FolderDestination(target, {
      fileSystem: fileSystem({
        rename: async (from, to) => {
          renaming();
          await gate;
          await NODE_FILE_SYSTEM.rename(from, to);
        },
      }),
    });
    const file = await localFile();
    const writing = destination.put(NAME, file.path);
    await reachedRename;
    expect(await readdir(target)).toEqual([`${NAME}.partial`]);
    expect(await destination.list()).toEqual([]);
    release();
    await writing;
    expect(await destination.list()).toEqual([{ name: NAME, sizeBytes: file.bytes.length }]);
    expect(await readdir(target)).toEqual([NAME]);
  });

  it('[backup:folder-rename-busy] EBUSY twice and then success; beyond the limit, rename_busy with no partial file left over', async () => {
    const attempts: string[] = [];
    let failures = 2;
    const busy = fileSystem({
      rename: async (from, to) => {
        attempts.push(from);
        if (failures > 0) {
          failures -= 1;
          throw errno('EBUSY');
        }
        await NODE_FILE_SYSTEM.rename(from, to);
      },
    });
    const file = await localFile();
    await expect(new FolderDestination(target, { fileSystem: busy, renameDelayMs: 1 }).put(NAME, file.path)).resolves.toMatchObject({
      sha256: file.sha256,
    });
    expect(attempts).toHaveLength(3);
    expect(await readdir(target)).toEqual([NAME]);

    for (const code of ['EBUSY', 'EACCES', 'EPERM']) {
      let calls = 0;
      const alwaysBusy = fileSystem({
        rename: () => {
          calls += 1;
          return Promise.reject(errno(code));
        },
      });
      const destination = new FolderDestination(target, { fileSystem: alwaysBusy, renameAttempts: 4, renameDelayMs: 1 });
      await expect(destination.put('other.phsbk', file.path)).rejects.toMatchObject({ code: 'rename_busy' });
      expect(calls).toBe(4);
      expect(await readdir(target)).toEqual([NAME]);
    }
  });

  it('a rename error that is not about a busy file does not retry', async () => {
    let calls = 0;
    const broken = fileSystem({
      rename: () => {
        calls += 1;
        return Promise.reject(errno('EXDEV'));
      },
    });
    const file = await localFile();
    await expect(new FolderDestination(target, { fileSystem: broken }).put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
    expect(calls).toBe(1);
    expect(await readdir(target)).toEqual([]);

    const strange = fileSystem({ rename: () => Promise.reject(new Error('no code')) });
    await expect(new FolderDestination(target, { fileSystem: strange }).put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
  });

  it('[backup:folder-read-checks-sha] re-reading what was written and reading with the expected sha check the sha256', async () => {
    const corrupting = fileSystem({
      rename: async (from, to) => {
        await NODE_FILE_SYSTEM.rename(from, to);
        await appendFile(to, 'x');
      },
    });
    const file = await localFile();
    await expect(new FolderDestination(target, { fileSystem: corrupting }).put(NAME, file.path)).rejects.toMatchObject({
      code: 'checksum_mismatch',
    });
    expect(await readdir(target)).toEqual([]);

    const destination = new FolderDestination(target);
    await destination.put(NAME, file.path);
    const output = join(local, 'read');
    await expect(destination.get(NAME, output, { expectedSha256: file.sha256 })).resolves.toMatchObject({ sha256: file.sha256 });
    await rm(output);

    await writeFile(join(target, NAME), randomBytes(200_000));
    const error = await destination.get(NAME, output, { expectedSha256: file.sha256 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackupError);
    expect(error).toMatchObject({ code: 'checksum_mismatch' });
    expect(await readdir(local)).not.toContain('read');
    expect(await readdir(local)).not.toContain('read.partial');
  });

  it('[backup:folder-check] writes, reads and deletes a probe file; an unavailable folder gives folder_unavailable', async () => {
    await expect(new FolderDestination(target).check()).resolves.toEqual({ ok: true });
    expect(await readdir(target)).toEqual([]);

    await expect(new FolderDestination(join(root, 'does-not-exist')).check()).resolves.toEqual({ ok: false, code: 'folder_unavailable' });

    await chmod(target, 0o500);
    await expect(new FolderDestination(target).check()).resolves.toEqual({ ok: false, code: 'folder_unavailable' });
    await chmod(target, 0o700);

    const alwaysBusy = fileSystem({ rename: () => Promise.reject(errno('EBUSY')) });
    await expect(new FolderDestination(target, { fileSystem: alwaysBusy, renameAttempts: 2, renameDelayMs: 1 }).check()).resolves.toEqual({
      ok: false,
      code: 'rename_busy',
    });
    expect(await readdir(target)).toEqual([]);
  });

  it('a missing folder and a failure to delete give folder_unavailable', async () => {
    const missing = new FolderDestination(join(root, 'does-not-exist'));
    const file = await localFile();
    await expect(missing.list()).rejects.toMatchObject({ code: 'folder_unavailable' });
    await expect(missing.put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
    await expect(new FolderDestination(join(root, 'does-not-exist')).get(NAME, join(local, 'x'))).rejects.toMatchObject({ code: 'backup_not_found' });
    expect(await readdir(local)).not.toContain('x.partial');
    await expect(new FolderDestination(target).put(NAME, join(local, 'does-not-exist'))).rejects.toMatchObject({ code: 'folder_unavailable' });
    expect(await readdir(target)).toEqual([]);

    const locked = fileSystem({ unlink: () => Promise.reject(errno('EACCES')) });
    await expect(new FolderDestination(target, { fileSystem: locked }).delete(NAME)).rejects.toMatchObject({ code: 'folder_unavailable' });
  });

  it('the default waits longer between attempts', async () => {
    const delays: number[] = [];
    let last = Date.now();
    let failures = 1;
    const busyOnce = fileSystem({
      rename: async (from, to) => {
        delays.push(Date.now() - last);
        last = Date.now();
        if (failures > 0) {
          failures -= 1;
          throw errno('EBUSY');
        }
        await NODE_FILE_SYSTEM.rename(from, to);
      },
    });
    await new FolderDestination(target, { fileSystem: busyOnce }).put(NAME, (await localFile()).path);
    expect(delays[1]).toBeGreaterThanOrEqual(200);
  });
});

describe('folder fsync and missing object', () => {
  it('[backup:folder-directory-fsync] the directory fsync runs after the rename and before the re-read', async () => {
    const events: string[] = [];
    const watching = fileSystem({
      rename: async (from, to) => {
        events.push('rename');
        await NODE_FILE_SYSTEM.rename(from, to);
      },
      syncDirectory: async (path) => {
        events.push(`fsync:${path === target ? 'destination-folder' : 'another-folder'}`);
        expect(await readdir(target)).toEqual([NAME]);
        await NODE_FILE_SYSTEM.syncDirectory(path);
      },
      open: (path, flags, mode) => {
        events.push(`open:${flags}:${path.endsWith('.partial') ? 'partial' : path === join(target, NAME) ? 'final' : 'local'}`);
        return NODE_FILE_SYSTEM.open(path, flags, mode);
      },
    });
    const file = await localFile();
    await new FolderDestination(target, { fileSystem: watching }).put(NAME, file.path);
    const afterRename = events.slice(events.indexOf('rename'));
    expect(afterRename).toEqual(['rename', 'fsync:destination-folder', 'open:r:final']);
  });

  it('the default directory fsync works on a real folder and fails on one that does not exist', async () => {
    await expect(NODE_FILE_SYSTEM.syncDirectory(target)).resolves.toBeUndefined();
    await expect(NODE_FILE_SYSTEM.syncDirectory(join(root, 'does-not-exist'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('[backup:folder-fsync-unsupported] EINVAL, ENOTSUP, ENOTTY, EPERM, EISDIR and EACCES do not fail the backup', async () => {
    const file = await localFile();
    for (const code of ['EINVAL', 'ENOTSUP', 'ENOTTY', 'EPERM', 'EISDIR', 'EACCES']) {
      const unsupported = fileSystem({ syncDirectory: () => Promise.reject(errno(code)) });
      const destination = new FolderDestination(target, { fileSystem: unsupported });
      await expect(destination.put(NAME, file.path)).resolves.toEqual({ sizeBytes: file.bytes.length, sha256: file.sha256 });
      expect((await readFile(join(target, NAME))).equals(file.bytes)).toBe(true);
      await destination.delete(NAME);
    }
  });

  it('[backup:folder-fsync-real-failure] EIO deletes the final file and gives folder_unavailable', async () => {
    const failing = fileSystem({ syncDirectory: () => Promise.reject(errno('EIO')) });
    const file = await localFile();
    await expect(new FolderDestination(target, { fileSystem: failing }).put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
    expect(await readdir(target)).toEqual([]);

    const strange = fileSystem({ syncDirectory: () => Promise.reject(new Error('no code')) });
    await expect(new FolderDestination(target, { fileSystem: strange }).put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
    expect(await readdir(target)).toEqual([]);
  });

  it('[backup:missing-object-folder] get of a nonexistent name gives backup_not_found; ENOENT from another source still gives folder_unavailable', async () => {
    const destination = new FolderDestination(target);
    const output = join(local, 'read');
    const error = await destination.get(NAME, output).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(BackupError);
    expect(error).toMatchObject({ code: 'backup_not_found' });
    expect(await readdir(local)).not.toContain('read.partial');

    const missingFolder = new FolderDestination(join(root, 'does-not-exist'));
    await expect(missingFolder.list()).rejects.toMatchObject({ code: 'folder_unavailable' });
    await expect(destination.put(NAME, join(local, 'does-not-exist'))).rejects.toMatchObject({ code: 'folder_unavailable' });
    const vanishing = fileSystem({
      syncDirectory: async (path) => {
        await rm(join(target, NAME));
        await NODE_FILE_SYSTEM.syncDirectory(path);
      },
    });
    const file = await localFile();
    await expect(new FolderDestination(target, { fileSystem: vanishing }).put(NAME, file.path)).rejects.toMatchObject({ code: 'folder_unavailable' });
    await destination.put(NAME, file.path);
    const denied = fileSystem({ open: (path, flags, mode) => (flags === 'r' ? Promise.reject(errno('EACCES')) : NODE_FILE_SYSTEM.open(path, flags, mode)) });
    await expect(new FolderDestination(target, { fileSystem: denied }).get(NAME, output)).rejects.toMatchObject({ code: 'folder_unavailable' });
  });
});

describe('destination helpers', () => {
  it('checkFailure returns the code of the backup error and lets any other one propagate', () => {
    expect(checkFailure(new BackupError('timeout'))).toEqual({ ok: false, code: 'timeout' });
    const other = new Error('programming error');
    expect(() => checkFailure(other)).toThrow(other);
  });

  it('writeFileFrom deletes what it wrote if the source fails', async () => {
    async function* failing(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      yield randomBytes(10);
      throw new Error('broken source');
    }
    const path = join(local, 'middle');
    await expect(writeFileFrom(path, failing())).rejects.toThrow('broken source');
    expect(await readdir(local)).toEqual([]);
  });
});
