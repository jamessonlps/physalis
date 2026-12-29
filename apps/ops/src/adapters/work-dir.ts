import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const RUN_DIR_PREFIX = 'run-';

export async function ensureWorkDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

export async function clearWorkDir(dir: string): Promise<number> {
  await ensureWorkDir(dir);
  const leftovers = (await readdir(dir)).filter((name) => name.startsWith(RUN_DIR_PREFIX));
  await Promise.all(leftovers.map((name) => rm(join(dir, name), { recursive: true, force: true })));
  return leftovers.length;
}
