import { readMasterKey } from '@physalis/backup';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runGenerateKey, USAGE } from './command.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '.evals', `ops-generate-key-${randomUUID()}`);

beforeAll(async () => {
  await mkdir(ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runGenerateKey(argv, { print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

describe('generate-key command', () => {
  it('[ops:generate-key] creates the key with mode 0600, prints the path and how to keep a copy, and never the key', async () => {
    const path = join(ROOT, 'master-key');

    const { code, out, err } = await run([path]);

    expect(code).toBe(0);
    expect(err).toBe('');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const written = (await readFile(path, 'utf8')).trim();
    expect(written).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(out).toContain(`Master key created at ${path}`);
    expect(out).toContain('password manager');
    expect(out).toContain(`cat ${path}`);
    expect(out).not.toContain(written);
    expect(out).not.toContain(written.slice(0, 20));
    await expect(readMasterKey(path)).resolves.toBeDefined();
  });

  it('[ops:generate-key] never overwrites: with the key already existing, does not change the file and exits with 1', async () => {
    const path = join(ROOT, 'key-existing');
    await writeFile(path, 'content that must not change\n', { mode: 0o600 });

    const { code, out, err } = await run([path]);

    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toBe(`A file already exists at ${path}: the key was not overwritten.\n`);
    expect(await readFile(path, 'utf8')).toBe('content that must not change\n');
  });

  it('[ops:generate-key] a folder that does not exist is refused with the system code, without creating anything', async () => {
    const path = join(ROOT, 'does-not-exist', 'key');

    const { code, err } = await run([path]);

    expect(code).toBe(1);
    expect(err).toBe(`Could not create the key at ${path} (ENOENT).\n`);
  });

  it('[ops:generate-key] ignores a leading `--`, which pnpm 12 passes through, and resolves a relative path from where it runs', async () => {
    const path = join(ROOT, 'key-relative');

    const { code, out } = await run(['--', relative(process.cwd(), path)]);

    expect(code).toBe(0);
    expect(out).toContain(`Master key created at ${path}`);
  });

  it('[ops:generate-key] without a path, or with more than one, shows the usage and exits with 2', async () => {
    for (const argv of [[], ['--'], ['a', 'b']]) {
      expect(await run(argv)).toEqual({ code: 2, out: '', err: USAGE });
    }
  });
});
