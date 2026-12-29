import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRAFANA_PASSWORD_LENGTH, newGrafanaPassword, runGenerateGrafanaPassword, USAGE } from './command.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '.evals', `ops-grafana-password-${randomUUID()}`);

beforeAll(async () => {
  await mkdir(ROOT, { recursive: true });
});

afterAll(async () => {
  await rm(ROOT, { recursive: true, force: true });
});

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runGenerateGrafanaPassword(argv, { print: (text) => out.push(text), printError: (text) => err.push(text) });
  return { code, out: out.join(''), err: err.join('') };
}

async function envFile(name: string, content: string, mode = 0o600): Promise<string> {
  const path = join(ROOT, name);
  await writeFile(path, content);
  await chmod(path, mode);
  return path;
}

function passwordOf(content: string): string {
  return [...content.matchAll(/^GRAFANA_ADMIN_PASSWORD=(.*)$/gm)].at(-1)?.[1] ?? '';
}

async function snapshot(path: string) {
  return { content: await readFile(path, 'utf8'), mode: (await stat(path)).mode & 0o777 };
}

describe('generate-grafana-password command', () => {
  it('[ops:grafana-password] appends 24 characters of [A-Za-z0-9] when missing, keeps the content and the 0600 mode, and the output carries the name and never the value', async () => {
    const before = 'POSTGRES_PASSWORD=abc\nAPP_PORT=8080\n';
    const path = await envFile('missing.env', before);

    const { code, out, err } = await run([path]);

    expect(code).toBe(0);
    expect(err).toBe('');
    const after = await readFile(path, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    const password = passwordOf(after);
    expect(password).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(password).toHaveLength(GRAFANA_PASSWORD_LENGTH);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(out).toContain('GRAFANA_ADMIN_PASSWORD');
    expect(out + err).not.toContain(password);
    expect(out + err).not.toContain(password.slice(0, 8));
  });

  it('[ops:grafana-password] the empty one (and the commented one) counts as missing; the file without a line break at the end does not stick the last line', async () => {
    const empty = await envFile('empty.env', '# GRAFANA_ADMIN_PASSWORD=commented\nGRAFANA_ADMIN_PASSWORD=\nAPP_PORT=8080');
    const noBreak = await envFile('no-break.env', 'APP_PORT=8080');

    expect((await run([empty])).code).toBe(0);
    expect((await run([noBreak])).code).toBe(0);

    expect((await readFile(noBreak, 'utf8')).split('\n')[0]).toBe('APP_PORT=8080');
    const content = await readFile(empty, 'utf8');
    expect(content.endsWith('\nAPP_PORT=8080')).toBe(true);
    expect(passwordOf(content)).toMatch(/^[A-Za-z0-9]{24}$/);
  });

  it('[ops:grafana-password] the existing one is kept, running it once or twice, without printing the value', async () => {
    const existing = await envFile('kept.env', 'GRAFANA_ADMIN_PASSWORD="existingpassword"\n', 0o640);
    const before = await snapshot(existing);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { code, out, err } = await run([existing]);
      expect(code).toBe(0);
      expect(err).toBe('');
      expect(out).toContain('kept');
      expect(out).not.toContain('existingpassword');
      expect(await snapshot(existing)).toEqual(before);
    }

    const generated = await envFile('generated.env', '');
    expect((await run([generated])).code).toBe(0);
    const once = await snapshot(generated);
    expect((await run([generated])).code).toBe(0);
    expect(await snapshot(generated)).toEqual(once);
  });

  it('[ops:grafana-password] each file gets a different password, with letters and digits only', async () => {
    const [first, second] = [await envFile('a.env', ''), await envFile('b.env', '')];
    await run([first]);
    await run([second]);
    expect(passwordOf(await readFile(first, 'utf8'))).not.toBe(passwordOf(await readFile(second, 'utf8')));
    for (let index = 0; index < 50; index += 1) expect(newGrafanaPassword()).toMatch(/^[A-Za-z0-9]{24}$/);
  });

  it('a file that does not exist exits with 1 and the system code, without creating anything', async () => {
    const path = join(ROOT, 'does-not-exist.env');

    const { code, out, err } = await run([path]);

    expect(code).toBe(1);
    expect(out).toBe('');
    expect(err).toBe(`Could not read or write the Grafana password at ${path} (ENOENT).\n`);
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('ignores a leading `--` and resolves a relative path; without a path, or with more than one, shows the usage and exits with 2', async () => {
    const path = await envFile('relative.env', '');
    expect((await run(['--', relative(process.cwd(), path)])).code).toBe(0);
    expect(await readFile(path, 'utf8')).toMatch(/^GRAFANA_ADMIN_PASSWORD=/m);
    for (const argv of [[], ['--'], ['a', 'b']]) expect(await run(argv)).toEqual({ code: 2, out: '', err: USAGE });
  });

  it('[ops:grafana-password] the empty GRAFANA_ADMIN_PASSWORD= line of the template is filled in place (only that line), the missing one is appended and the commented one stays as it is', async () => {
    const template = '# Password of Grafana\nGRAFANA_ADMIN_PASSWORD=\nAPP_PORT=8080\n';
    const inPlace = await envFile('in-place.env', template, 0o640);
    const missing = await envFile('absent.env', 'APP_PORT=8080\n');
    const commented = await envFile('commented.env', '# GRAFANA_ADMIN_PASSWORD=example\n');

    for (const path of [inPlace, missing, commented]) expect((await run([path])).code).toBe(0);

    const filled = await readFile(inPlace, 'utf8');
    expect(filled).toMatch(/^# Password of Grafana\nGRAFANA_ADMIN_PASSWORD=[A-Za-z0-9]{24}\nAPP_PORT=8080\n$/);
    expect(filled.match(/^GRAFANA_ADMIN_PASSWORD=/gm)).toHaveLength(1);
    expect((await stat(inPlace)).mode & 0o777).toBe(0o640);
    expect(passwordOf(await readFile(missing, 'utf8'))).toMatch(/^[A-Za-z0-9]{24}$/);
    const text = await readFile(commented, 'utf8');
    expect(text.startsWith('# GRAFANA_ADMIN_PASSWORD=example\n')).toBe(true);
    expect(text.match(/^GRAFANA_ADMIN_PASSWORD=/gm)).toHaveLength(1);
  });
});
