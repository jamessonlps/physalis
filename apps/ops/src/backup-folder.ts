import { BackupError, FolderDestination, type BackupDestination, type DestinationCheck, type DestinationObject, type GetOptions, type TransferredFile } from '@physalis/backup';
import { mkdir, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${sep}`);
}

const unavailable = () => new BackupError('folder_unavailable');

async function realOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function assertExistingAncestorInside(root: string, target: string): Promise<void> {
  let candidate = target;
  let real = await realOrUndefined(candidate);
  while (real === undefined) {
    candidate = dirname(candidate);
    real = await realOrUndefined(candidate);
  }
  if (!inside(root, real)) throw unavailable();
}

export async function resolveBackupFolder(root: string, path: string, options: { readonly create: boolean }): Promise<string> {
  const rootReal = await realOrUndefined(root);
  if (rootReal === undefined) throw unavailable();
  const target = join(rootReal, path);
  await assertExistingAncestorInside(rootReal, target);
  if (options.create) {
    try {
      await mkdir(target, { recursive: true, mode: 0o700 });
    } catch {
      throw unavailable();
    }
  }
  const real = await realOrUndefined(target);
  if (real === undefined || !inside(rootReal, real)) throw unavailable();
  return real;
}

export class SubfolderDestination implements BackupDestination {
  readonly #root: string;
  readonly #path: string;
  #opened: Promise<FolderDestination> | undefined;

  constructor(root: string, path: string) {
    this.#root = root;
    this.#path = path;
  }

  #open(): Promise<FolderDestination> {
    this.#opened ??= resolveBackupFolder(this.#root, this.#path, { create: true }).then((dir) => new FolderDestination(dir));
    return this.#opened;
  }

  async put(name: string, localPath: string): Promise<TransferredFile> {
    return (await this.#open()).put(name, localPath);
  }

  async get(name: string, localOutputPath: string, options?: GetOptions): Promise<TransferredFile> {
    return (await this.#open()).get(name, localOutputPath, options);
  }

  async list(): Promise<DestinationObject[]> {
    return (await this.#open()).list();
  }

  async delete(name: string): Promise<void> {
    await (await this.#open()).delete(name);
  }

  async check(): Promise<DestinationCheck> {
    let destination: FolderDestination;
    try {
      destination = await this.#open();
    } catch {
      return { ok: false, code: 'folder_unavailable' };
    }
    return destination.check();
  }
}
