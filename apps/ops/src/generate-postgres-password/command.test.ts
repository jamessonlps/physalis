import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newPostgresPassword, runGeneratePostgresPassword, USAGE } from './command.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '.evals', `ops-postgres-password-${randomUUID()}`);

beforeAll(async () => {
  await mkdir(ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runGeneratePostgresPassword(argv, { print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

async function envFile(name: string, content: string): Promise<string> {
  const path = join(ROOT, name);
  await writeFile(path, content);
  await chmod(path, 0o600);
  return path;
}

describe('command generate-postgres-password', () => {
  it('[ops:postgres-password] appends 24 bytes in hexadecimal when missing or empty, keeps the mode and never prints the value', async () => {
    const missing = await envFile('missing.env', 'APP_PORT=8080\n');
    const empty = await envFile('empty.env', 'POSTGRES_PASSWORD=\n');

    for (const path of [missing, empty]) {
      const { code, out, err } = await run([path]);
      expect(code).toBe(0);
      const password = [...(await readFile(path, 'utf8')).matchAll(/^POSTGRES_PASSWORD=(.*)$/gm)].at(-1)?.[1] ?? '';
      expect(password).toMatch(/^[0-9a-f]{48}$/);
      expect(out).toContain('POSTGRES_PASSWORD');
      expect(out + err).not.toContain(password);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    expect(newPostgresPassword()).not.toBe(newPostgresPassword());
  });

  it('[ops:postgres-password] the existing one (the one of a database that already exists) is never replaced', async () => {
    const path = await envFile('exists.env', 'POSTGRES_PASSWORD=from-the-database-that-already-exists\n');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { code, out } = await run([path]);
      expect(code).toBe(0);
      expect(out).toContain('kept');
      expect(await readFile(path, 'utf8')).toBe('POSTGRES_PASSWORD=from-the-database-that-already-exists\n');
    }
  });

  it('without a path shows the usage and exits with 2', async () => {
    expect(await run([])).toEqual({ code: 2, out: '', err: USAGE });
  });

  it('[ops:postgres-password] the empty POSTGRES_PASSWORD= line of the template is filled in place (only that line), the missing one is appended and the commented one stays as it is', async () => {
    const inPlace = await envFile('in-place.env', '# Password\nPOSTGRES_PASSWORD=\nAPP_PORT=8080\n');
    const commented = await envFile('commented.env', '# POSTGRES_PASSWORD=example\n');

    for (const path of [inPlace, commented]) expect((await run([path])).code).toBe(0);

    expect(await readFile(inPlace, 'utf8')).toMatch(/^# Password\nPOSTGRES_PASSWORD=[0-9a-f]{48}\nAPP_PORT=8080\n$/);
    const text = await readFile(commented, 'utf8');
    expect(text.startsWith('# POSTGRES_PASSWORD=example\n')).toBe(true);
    expect(text.match(/^POSTGRES_PASSWORD=/gm)).toHaveLength(1);
  });
});
