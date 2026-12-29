import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runGenerateSecretsKey, USAGE } from './command.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '.evals', `ops-secrets-key-${randomUUID()}`);

beforeAll(async () => {
  await mkdir(ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runGenerateSecretsKey(argv, { print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

async function envFile(name: string, content: string, mode = 0o600): Promise<string> {
  const path = join(ROOT, name);
  await writeFile(path, content);
  await chmod(path, mode);
  return path;
}

function keyOf(content: string): string {
  return /^SECRETS_KEY=(.*)$/m.exec(content)?.[1] ?? '';
}

async function snapshot(path: string) {
  return { content: await readFile(path, 'utf8'), mode: (await stat(path)).mode & 0o777 };
}

describe('generate-secrets-key command', () => {
  it('[ops:generated-secrets-key] appends 32 random bytes in base64 when missing, keeps the mode and the content, and the output carries the name and never the value', async () => {
    const before = 'POSTGRES_PASSWORD=abc\nAPP_PORT=8080\n';
    const path = await envFile('generated.env', before, 0o640);

    const { code, out, err } = await run([path]);

    expect(code).toBe(0);
    expect(err).toBe('');
    const after = await readFile(path, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    const key = keyOf(after);
    expect(key).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(key, 'base64')).toHaveLength(32);
    expect((await stat(path)).mode & 0o777).toBe(0o640);
    expect(out).toContain('SECRETS_KEY');
    expect(out + err).not.toContain(key);
    expect(out + err).not.toContain(key.slice(0, 12));
  });

  it('[ops:generated-secrets-key] each file gets a different key, and the file without a line break at the end does not stick the last line', async () => {
    const first = await envFile('a.env', 'APP_PORT=8080');
    const second = await envFile('b.env', '');

    expect((await run([first])).code).toBe(0);
    expect((await run([second])).code).toBe(0);

    const [a, b] = [await readFile(first, 'utf8'), await readFile(second, 'utf8')];
    expect(a.split('\n')[0]).toBe('APP_PORT=8080');
    expect(keyOf(a)).not.toBe(keyOf(b));
  });

  it('[ops:generated-secrets-key] the existing one is kept (not even once, nor running it again), and the commented or empty one does not count', async () => {
    const existing = await envFile('kept.env', 'SECRETS_KEY="existingkey"\n');
    const before = await snapshot(existing);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { code, out, err } = await run([existing]);
      expect(code).toBe(0);
      expect(err).toBe('');
      expect(out).toContain('kept');
      expect(out).not.toContain('existingkey');
      expect(await snapshot(existing)).toEqual(before);
    }

    const blank = await envFile('empty.env', '# SECRETS_KEY=commented\nSECRETS_KEY=\n');
    expect((await run([blank])).code).toBe(0);
    expect(await readFile(blank, 'utf8')).toMatch(/^SECRETS_KEY=[A-Za-z0-9+/]{43}=$/m);
    const generated = await snapshot(blank);
    expect((await run([blank])).code).toBe(0);
    expect(await snapshot(blank)).toEqual(generated);
  });

  it('a file that does not exist exits with 1, with the system code, without creating anything', async () => {
    const path = join(ROOT, 'does-not-exist.env');

    const { code, out, err } = await run([path]);

    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toBe(`Could not read or write the secrets key at ${path} (ENOENT).\n`);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('ignores a leading `--` and resolves a relative path; without a path, or with more than one, shows the usage and exits with 2', async () => {
    const path = await envFile('relative.env', '');
    expect((await run(['--', relative(process.cwd(), path)])).code).toBe(0);
    expect(await readFile(path, 'utf8')).toMatch(/^SECRETS_KEY=/m);
    for (const argv of [[], ['--'], ['a', 'b']]) expect(await run(argv)).toEqual({ code: 2, out: '', err: USAGE });
  });

  it('[ops:generated-secrets-key] the empty SECRETS_KEY= line of the template is filled in place (only that line), and the commented one stays as it is', async () => {
    const inPlace = await envFile('in-place.env', '# Key\nSECRETS_KEY=\nAPP_PORT=8080\n', 0o640);
    const commented = await envFile('only-commented.env', '# SECRETS_KEY=example\n');

    for (const path of [inPlace, commented]) expect((await run([path])).code).toBe(0);

    const filled = await readFile(inPlace, 'utf8');
    expect(filled).toMatch(/^# Key\nSECRETS_KEY=[A-Za-z0-9+/]{43}=\nAPP_PORT=8080\n$/);
    expect((await stat(inPlace)).mode & 0o777).toBe(0o640);
    const text = await readFile(commented, 'utf8');
    expect(text.startsWith('# SECRETS_KEY=example\n')).toBe(true);
    expect(text.match(/^SECRETS_KEY=/gm)).toHaveLength(1);
  });
});
