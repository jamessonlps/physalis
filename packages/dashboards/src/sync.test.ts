import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { syncGeneratedFiles } from './sync.ts';

describe('[dashboards:sync-generated] syncGeneratedFiles writes, compares and prunes the generated files', () => {
  let root = '';

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'dashboards-sync-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const files = new Map([
    ['dashboards/a.json', '{"a":1}\n'],
    ['alerting/physalis.json', '{"alerts":[]}\n'],
  ]);

  async function seed(path: string, content: string): Promise<void> {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }

  it('[dashboards:sync-generated] creates the missing files, including their folders', async () => {
    const result = await syncGeneratedFiles(root, files, { check: false });
    expect(result).toEqual({ problems: [], count: 2 });
    expect(await readFile(join(root, 'dashboards/a.json'), 'utf8')).toBe('{"a":1}\n');
    expect(await readFile(join(root, 'alerting/physalis.json'), 'utf8')).toBe('{"alerts":[]}\n');
  });

  it('[dashboards:sync-generated] rewrites a file that differs and leaves an identical one alone', async () => {
    await seed('dashboards/a.json', 'old');
    await seed('alerting/physalis.json', '{"alerts":[]}\n');
    const result = await syncGeneratedFiles(root, files, { check: false });
    expect(result.problems).toEqual([]);
    expect(await readFile(join(root, 'dashboards/a.json'), 'utf8')).toBe('{"a":1}\n');
    expect(await readFile(join(root, 'alerting/physalis.json'), 'utf8')).toBe('{"alerts":[]}\n');
  });

  it('[dashboards:sync-generated] removes the leftover .json files in the generated folders and keeps everything else', async () => {
    await seed('dashboards/a.json', '{"a":1}\n');
    await seed('alerting/physalis.json', '{"alerts":[]}\n');
    await seed('dashboards/leftover.json', '{}');
    await seed('alerting/old.json', '{}');
    await seed('dashboards/notes.txt', 'keep');
    await seed('other/x.json', 'keep');
    const result = await syncGeneratedFiles(root, files, { check: false });
    expect(result).toEqual({ problems: [], count: 2 });
    expect((await readdir(join(root, 'dashboards'))).sort()).toEqual(['a.json', 'notes.txt']);
    expect(await readdir(join(root, 'alerting'))).toEqual(['physalis.json']);
    expect(await readdir(join(root, 'other'))).toEqual(['x.json']);
  });

  it('[dashboards:sync-generated] with check, writes and removes nothing and lists missing, different and leftover files', async () => {
    await seed('dashboards/a.json', 'old');
    await seed('dashboards/leftover.json', '{}');
    const result = await syncGeneratedFiles(root, files, { check: true });
    expect(result.count).toBe(2);
    expect(result.problems.sort()).toEqual([
      'alerting/physalis.json: missing',
      'dashboards/a.json: differs from the generated file',
      'dashboards/leftover.json: not generated (leftover)',
    ]);
    expect(await readFile(join(root, 'dashboards/a.json'), 'utf8')).toBe('old');
    expect(await readFile(join(root, 'dashboards/leftover.json'), 'utf8')).toBe('{}');
    expect(await readdir(root)).toEqual(['dashboards']);
  });

  it('[dashboards:sync-generated] with check, reports nothing when everything matches', async () => {
    await syncGeneratedFiles(root, files, { check: false });
    expect(await syncGeneratedFiles(root, files, { check: true })).toEqual({ problems: [], count: 2 });
  });
});
