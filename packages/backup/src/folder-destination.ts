import { createHash } from 'node:crypto';
import { open, readdir, rename, stat, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { finishDownload, handleChunks, writeFileFrom } from './chunks.ts';
import { assertObjectName, checkFailure, probeName } from './destination.ts';
import type { BackupDestination, DestinationCheck, DestinationObject, GetOptions, TransferredFile } from './destination.ts';
import { BackupError, errnoCode } from './errors.ts';
import { PARTIAL_SUFFIX } from './file-format.ts';

export interface FolderFileSystem {
  open(path: string, flags: string, mode?: number): Promise<FileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  readdir(path: string): Promise<string[]>;
  stat(path: string): Promise<{ size: number; isFile(): boolean }>;
  syncDirectory(path: string): Promise<void>;
}

export const NODE_FILE_SYSTEM: FolderFileSystem = {
  open: (path, flags, mode) => open(path, flags, mode),
  rename: (from, to) => rename(from, to),
  unlink: (path) => unlink(path),
  readdir: (path) => readdir(path),
  stat: (path) => stat(path),
  syncDirectory: async (path) => {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  },
};

export interface FolderDestinationOptions {
  fileSystem?: FolderFileSystem;
  renameAttempts?: number;
  renameDelayMs?: number;
}

const BUSY_CODES = new Set<string | undefined>(['EBUSY', 'EACCES', 'EPERM']);
const SYNC_DIRECTORY_UNSUPPORTED = new Set<string | undefined>(['EINVAL', 'ENOTSUP', 'ENOTTY', 'EPERM', 'EISDIR', 'EACCES']);
const MAX_RENAME_DELAY_MS = 5_000;
const FILE_MODE = 0o600;

export class FolderDestination implements BackupDestination {
  readonly #dir: string;
  readonly #fs: FolderFileSystem;
  readonly #renameAttempts: number;
  readonly #renameDelayMs: number;

  constructor(dir: string, options: FolderDestinationOptions = {}) {
    this.#dir = dir;
    this.#fs = options.fileSystem ?? NODE_FILE_SYSTEM;
    this.#renameAttempts = options.renameAttempts ?? 8;
    this.#renameDelayMs = options.renameDelayMs ?? 250;
  }

  async put(name: string, localPath: string): Promise<TransferredFile> {
    assertObjectName(name);
    return this.#store(name, this.#chunks(localPath));
  }

  async get(name: string, localOutputPath: string, options: GetOptions = {}): Promise<TransferredFile> {
    assertObjectName(name);
    const partial = `${localOutputPath}${PARTIAL_SUFFIX}`;
    const read = await this.#guard(() => writeFileFrom(partial, this.#objectChunks(join(this.#dir, name))));
    return finishDownload(partial, localOutputPath, read, options.expectedSha256);
  }

  async list(): Promise<DestinationObject[]> {
    return this.#guard(async () => {
      const objects: DestinationObject[] = [];
      for (const name of (await this.#fs.readdir(this.#dir)).sort()) {
        if (name.endsWith(PARTIAL_SUFFIX)) continue;
        const info = await this.#fs.stat(join(this.#dir, name));
        if (info.isFile()) objects.push({ name, sizeBytes: info.size });
      }
      return objects;
    });
  }

  async delete(name: string): Promise<void> {
    assertObjectName(name);
    await this.#guard(() => this.#remove(join(this.#dir, name)));
  }

  async check(): Promise<DestinationCheck> {
    const name = probeName();
    try {
      await this.#store(name, [Buffer.from(`physalis ${name}\n`)]);
      await this.delete(name);
      return { ok: true };
    } catch (error) {
      return checkFailure(error);
    }
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof BackupError) throw error;
      throw new BackupError('folder_unavailable');
    }
  }

  async #store(name: string, source: AsyncIterable<Buffer> | Iterable<Buffer>): Promise<TransferredFile> {
    return this.#guard(async () => {
      const target = join(this.#dir, name);
      const partial = `${target}${PARTIAL_SUFFIX}`;
      const written = await this.#write(partial, source);
      await this.#renameWithRetry(partial, target);
      await this.#syncDirectory(target);
      const reread = createHash('sha256');
      for await (const chunk of this.#chunks(target)) reread.update(chunk);
      if (reread.digest('hex') !== written.sha256) {
        await this.#remove(target);
        throw new BackupError('checksum_mismatch');
      }
      return written;
    });
  }

  async #syncDirectory(target: string): Promise<void> {
    try {
      await this.#fs.syncDirectory(this.#dir);
    } catch (error) {
      if (SYNC_DIRECTORY_UNSUPPORTED.has(errnoCode(error))) return;
      await this.#remove(target);
      throw new BackupError('folder_unavailable');
    }
  }

  async #remove(path: string): Promise<void> {
    try {
      await this.#fs.unlink(path);
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') throw error;
    }
  }

  async *#objectChunks(path: string): AsyncGenerator<Buffer> {
    let handle: FileHandle;
    try {
      handle = await this.#fs.open(path, 'r');
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') throw new BackupError('backup_not_found');
      throw error;
    }
    try {
      yield* handleChunks(handle);
    } finally {
      await handle.close();
    }
  }

  async *#chunks(path: string): AsyncGenerator<Buffer> {
    const handle = await this.#fs.open(path, 'r');
    try {
      yield* handleChunks(handle);
    } finally {
      await handle.close();
    }
  }

  async #write(path: string, source: AsyncIterable<Buffer> | Iterable<Buffer>): Promise<TransferredFile> {
    const target = await this.#fs.open(path, 'w', FILE_MODE);
    const hash = createHash('sha256');
    let sizeBytes = 0;
    try {
      for await (const chunk of source) {
        hash.update(chunk);
        sizeBytes += chunk.length;
        await target.write(chunk);
      }
      await target.sync();
    } catch (error) {
      await target.close();
      await this.#remove(path);
      throw error;
    }
    await target.close();
    return { sizeBytes, sha256: hash.digest('hex') };
  }

  async #renameWithRetry(from: string, to: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.#fs.rename(from, to);
        return;
      } catch (error) {
        const busy = BUSY_CODES.has(errnoCode(error));
        if (!busy || attempt >= this.#renameAttempts) {
          await this.#remove(from);
          throw new BackupError(busy ? 'rename_busy' : 'folder_unavailable');
        }
        await sleep(Math.min(this.#renameDelayMs * 2 ** (attempt - 1), MAX_RENAME_DELAY_MS));
      }
    }
  }
}
