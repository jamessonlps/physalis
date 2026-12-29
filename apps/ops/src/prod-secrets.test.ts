import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderEnvExample } from './prod-env-example/command.ts';

const PROD_SH = join(import.meta.dirname, '../../../infra/prod/prod.sh');
const SECRET_NAMES = ['POSTGRES_PASSWORD', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'SECRETS_KEY', 'GRAFANA_ADMIN_PASSWORD'] as const;

let sandbox: string;
let stubs: string;
let envFile: string;
let keyFile: string;
let calls: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-prod-secrets-'));
  stubs = join(sandbox, 'bin');
  envFile = join(sandbox, 'proof.env');
  keyFile = join(sandbox, 'key', 'master-key');
  calls = join(sandbox, 'docker-calls');
  await mkdir(join(sandbox, 'home'));
  await mkdir(stubs);
  await writeFile(calls, '');
  const docker = join(stubs, 'docker');
  const probe = SECRET_NAMES.map((name) => `grep -q '^${name}=.' '${envFile}' && n=$((n + 1))`).join('; ');
  await writeFile(docker, `#!/bin/sh\nn=0; ${probe}\nprintf 'SECRETS=%s %s\\n' "$n" "$*" >> '${calls}'\ncase "$*" in *' exec '*) echo b ;; esac\nexit 0\n`);
  await chmod(docker, 0o755);
  const uname = join(stubs, 'uname');
  await writeFile(uname, '#!/bin/sh\necho Linux\n');
  await chmod(uname, 0o755);
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function env(...lines: readonly string[]): Promise<void> {
  await writeFile(envFile, [`BACKUP_HOST_DIR=${join(sandbox, 'backups')}`, `BACKUP_KEY_FILE=${keyFile}`, ...lines, ''].join('\n'), { mode: 0o600 });
}

async function masterKey(): Promise<void> {
  await mkdir(dirname(keyFile), { recursive: true });
  await writeFile(keyFile, 'test key\n', { mode: 0o600 });
}

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly docker: string[];
}

async function prod(command: string): Promise<Outcome> {
  const result = spawnSync('/bin/bash', [PROD_SH, command], {
    env: {
      PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: join(sandbox, 'home'),
      PROD_PROJECT: 'physalis-prod-verify-secrets',
      PROD_ENV_FILE: envFile,
      PROD_PROC_VERSION: join(sandbox, 'proc'),
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  const docker = (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== '');
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, docker };
}

async function valueOf(name: string): Promise<string> {
  return [...(await readFile(envFile, 'utf8')).matchAll(new RegExp(`^${name}=(.*)$`, 'gm'))].at(-1)?.[1] ?? '';
}

describe('[prod:secrets-on-start] up and update generate the missing secrets before compose and never overwrite the existing ones', () => {
  it.each(['up', 'update'])('[prod:secrets-on-start] %s on a file copied from the template (empty secrets): generates the five before the first call to compose, without printing any', async (command) => {
    await env('POSTGRES_PASSWORD=', 'S3_ACCESS_KEY_ID=', 'S3_SECRET_ACCESS_KEY=', 'SECRETS_KEY=', 'GRAFANA_ADMIN_PASSWORD=');
    await masterKey();

    const outcome = await prod(command);

    expect(outcome.code, outcome.stderr).toBe(0);
    expect(await valueOf('POSTGRES_PASSWORD')).toMatch(/^[0-9a-f]{48}$/);
    expect(await valueOf('S3_ACCESS_KEY_ID')).toMatch(/^AK[A-Z0-9]{18}$/);
    expect(await valueOf('S3_SECRET_ACCESS_KEY')).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(await valueOf('SECRETS_KEY')).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(await valueOf('GRAFANA_ADMIN_PASSWORD')).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(outcome.docker.length).toBeGreaterThan(0);
    for (const call of outcome.docker) expect(call.startsWith('SECRETS=5 '), call).toBe(true);
    for (const name of SECRET_NAMES) {
      const value = await valueOf(name);
      expect(`${outcome.stdout}${outcome.stderr}${outcome.docker.join('\n')}`, name).not.toContain(value);
    }
    expect((await stat(envFile)).mode & 0o777).toBe(0o600);
  });

  it.each(['up', 'update'])('[prod:secrets-on-start] %s on a file without the secret lines also appends them', async (command) => {
    await env();
    await masterKey();

    const outcome = await prod(command);

    expect(outcome.code, outcome.stderr).toBe(0);
    for (const name of SECRET_NAMES) expect(await valueOf(name), name).not.toBe('');
    for (const call of outcome.docker) expect(call.startsWith('SECRETS=5 '), call).toBe(true);
  });

  it.each(['up', 'update'])('[prod:secrets-on-start] %s with the five secrets already filled in does not change the file (byte by byte) and repeating does not either', async (command) => {
    await env(
      'POSTGRES_PASSWORD=password-of-the-database-that-exists',
      'S3_ACCESS_KEY_ID=AKEXISTING000000000',
      'S3_SECRET_ACCESS_KEY=existingsecret',
      'SECRETS_KEY=existingkey',
      'GRAFANA_ADMIN_PASSWORD=grafanapassword',
    );
    await masterKey();
    const before = await readFile(envFile, 'utf8');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const outcome = await prod(command);
      expect(outcome.code, outcome.stderr).toBe(0);
      expect(await readFile(envFile, 'utf8')).toBe(before);
    }
  });

  it.each(['up', 'update'])('[prod:secrets-on-start] %s on a .env.prod copied from the generated template fills each secret in place, without a duplicated line', async (command) => {
    await writeFile(envFile, `${renderEnvExample()}\nBACKUP_HOST_DIR=${join(sandbox, 'backups')}\nBACKUP_KEY_FILE=${keyFile}\n`, { mode: 0o600 });
    await masterKey();

    const outcome = await prod(command);

    expect(outcome.code, outcome.stderr).toBe(0);
    const content = await readFile(envFile, 'utf8');
    for (const name of SECRET_NAMES) {
      expect(content.match(new RegExp(`^${name}=`, 'gm')), name).toHaveLength(1);
      expect(await valueOf(name), name).not.toBe('');
    }
    expect(content).toMatch(/# Generated by prod:keys if empty\.\nPOSTGRES_PASSWORD=[0-9a-f]{48}\n/);
    expect(content).toMatch(/# Generated by prod:keys if empty\.\nGRAFANA_ADMIN_PASSWORD=[A-Za-z0-9]{24}\n/);
    for (const call of outcome.docker) expect(call.startsWith('SECRETS=5 '), call).toBe(true);
  });

  it('[prod:secrets-on-start] generated once, the second up keeps the same values', async () => {
    await env();
    await masterKey();
    expect((await prod('up')).code).toBe(0);
    const once = await readFile(envFile, 'utf8');

    expect((await prod('up')).code).toBe(0);

    expect(await readFile(envFile, 'utf8')).toBe(once);
  });

  it.each(['up', 'update'])('[prod:secrets-on-start] %s without the master key refuses, without calling docker and without creating the key (it is born only in prod:keys)', async (command) => {
    await env();

    const outcome = await prod(command);

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain(`The master key does not exist at ${keyFile}: create it with pnpm run prod:keys`);
    expect(outcome.docker).toEqual([]);
    await expect(stat(keyFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('[prod:secrets-on-start] prod:keys generates the master key and the five secrets, without calling docker or printing a value', async () => {
    await env();

    const outcome = await prod('keys');

    expect(outcome.code, outcome.stderr).toBe(0);
    expect((await stat(keyFile)).mode & 0o777).toBe(0o600);
    for (const name of SECRET_NAMES) {
      const value = await valueOf(name);
      expect(value, name).not.toBe('');
      expect(`${outcome.stdout}${outcome.stderr}`, name).not.toContain(value);
    }
    expect(outcome.docker).toEqual([]);
  });
});
