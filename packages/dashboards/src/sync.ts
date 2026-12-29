import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const GENERATED_DIRS = ['dashboards', 'alerting'];

export interface SyncResult {
  problems: string[];
  count: number;
}

async function existing(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const dir of GENERATED_DIRS) {
    const names = await readdir(join(root, dir)).catch((): string[] => []);
    for (const name of names) if (name.endsWith('.json')) found.push(`${dir}/${name}`);
  }
  return found;
}

export async function syncGeneratedFiles(root: string, files: Map<string, string>, options: { check: boolean }): Promise<SyncResult> {
  const problems: string[] = [];
  for (const [path, content] of files) {
    const target = join(root, path);
    const current = await readFile(target, 'utf8').catch(() => undefined);
    if (current === content) continue;
    if (options.check) problems.push(`${path}: ${current === undefined ? 'missing' : 'differs from the generated file'}`);
    else {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
  for (const path of await existing(root)) {
    if (files.has(path)) continue;
    if (options.check) problems.push(`${path}: not generated (leftover)`);
    else await rm(join(root, path));
  }
  return { problems, count: files.size };
}
