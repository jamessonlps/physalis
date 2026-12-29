import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PROD_SH = join(import.meta.dirname, '../../../infra/prod/prod.sh');

let sandbox: string;
let stubs: string;
let envFile: string;
let calls: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-prod-observability-'));
  stubs = join(sandbox, 'bin');
  envFile = join(sandbox, 'proof.env');
  calls = join(sandbox, 'docker-calls');
  await mkdir(join(sandbox, 'home'));
  await mkdir(join(sandbox, 'key'));
  await mkdir(stubs);
  await writeFile(join(sandbox, 'key', 'master-key'), 'test key\n');
  await writeFile(calls, '');
  const docker = join(stubs, 'docker');
  await writeFile(
    docker,
    `#!/bin/sh\nprintf 'PROD_TELEMETRY=%s %s\\n' "\${PROD_TELEMETRY:-}" "$*" >> '${calls}'\ncase "$*" in *' exec '*) echo b ;; esac\nexit 0\n`,
  );
  await chmod(docker, 0o755);
  const uname = join(stubs, 'uname');
  await writeFile(uname, '#!/bin/sh\necho Linux\n');
  await chmod(uname, 0o755);
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function env(...lines: readonly string[]): Promise<void> {
  await writeFile(envFile, [`BACKUP_HOST_DIR=${join(sandbox, 'backups')}`, `BACKUP_KEY_FILE=${join(sandbox, 'key', 'master-key')}`, ...lines, ''].join('\n'));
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
      PROD_PROJECT: 'physalis-prod-verify-observability',
      PROD_ENV_FILE: envFile,
      PROD_PROC_VERSION: join(sandbox, 'proc'),
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  const docker = (await readFile(calls, 'utf8')).split('\n').filter((line) => line !== '');
  return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, docker };
}

function upCall(outcome: Outcome): string {
  return outcome.docker.filter((line) => line.includes(' up -d --build ')).join('\n');
}

const withProfile = (): string =>
  `PROD_TELEMETRY=true compose -f infra/prod/compose.yml --env-file ${envFile} -p physalis-prod-verify-observability --profile diagnostic up -d --build --wait --wait-timeout 300`;
const withoutProfile = (): string =>
  `PROD_TELEMETRY= compose -f infra/prod/compose.yml --env-file ${envFile} -p physalis-prod-verify-observability up -d --build --wait --wait-timeout 300`;

async function grafanaPassword(): Promise<string> {
  return [...(await readFile(envFile, 'utf8')).matchAll(/^GRAFANA_ADMIN_PASSWORD=(.*)$/gm)].at(-1)?.[1] ?? '';
}

describe('[prod:default-observability] observability stays on in up and update, and only OBSERVABILITY_ENABLED=false turns it off', () => {
  it.each([
    ['without the variable', []],
    ['with OBSERVABILITY_ENABLED=true', ['OBSERVABILITY_ENABLED=true']],
    ['with OBSERVABILITY_ENABLED empty', ['OBSERVABILITY_ENABLED=']],
    ['with another value', ['OBSERVABILITY_ENABLED=sim']],
  ])('[prod:default-observability] %s, up and update start the diagnostic profile with PROD_TELEMETRY=true and say the app, Grafana and where the password is', async (_case, lines) => {
    await env(...lines);

    for (const command of ['up', 'update']) {
      await writeFile(calls, '');
      const outcome = await prod(command);

      expect(outcome.code, outcome.stderr).toBe(0);
      expect(upCall(outcome)).toBe(withProfile());
      expect(outcome.stdout).toContain('App at http://127.0.0.1:8080.');
      expect(outcome.stdout).toContain('Grafana at http://127.0.0.1:3300 (user admin).');
      expect(outcome.stdout).toContain(`The Grafana password is in GRAFANA_ADMIN_PASSWORD in ${envFile}.`);
      const password = await grafanaPassword();
      expect(password).toMatch(/^[A-Za-z0-9]{24}$/);
      expect(`${outcome.stdout}${outcome.stderr}${outcome.docker.join('\n')}`).not.toContain(password);
    }
  });

  it.each(['up', 'update'])('[prod:default-observability] %s with the ports of the file says their addresses', async (command) => {
    await env('APP_PORT=8181', 'PROD_GRAFANA_PORT=3401');

    const outcome = await prod(command);

    expect(outcome.code, outcome.stderr).toBe(0);
    expect(outcome.stdout).toContain('App at http://127.0.0.1:8181.');
    expect(outcome.stdout).toContain('Grafana at http://127.0.0.1:3401 (user admin).');
  });

  it('[prod:default-observability] with OBSERVABILITY_ENABLED=false, up and update start without the profile and without telemetry, and do not mention Grafana', async () => {
    await env('OBSERVABILITY_ENABLED=false', 'APP_PORT=8181');

    for (const command of ['up', 'update']) {
      await writeFile(calls, '');
      const outcome = await prod(command);

      expect(outcome.code, outcome.stderr).toBe(0);
      expect(upCall(outcome)).toBe(withoutProfile());
      expect(outcome.stdout).toContain('App at http://127.0.0.1:8181.');
      expect(outcome.stdout).not.toContain('Grafana at http');
      expect(outcome.stdout).not.toContain('The Grafana password is in');
    }
  });

  it('[prod:default-observability] prod:paths shows the effective value (on without the variable, off only with false), without calling docker', async () => {
    await env();
    const byDefault = await prod('paths');
    await env('OBSERVABILITY_ENABLED=true');
    const explicit = await prod('paths');
    await env('OBSERVABILITY_ENABLED="false"');
    const off = await prod('paths');

    expect(byDefault.stdout).toContain('OBSERVABILITY_ENABLED=true\n');
    expect(explicit.stdout).toContain('OBSERVABILITY_ENABLED=true\n');
    expect(off.stdout).toContain('OBSERVABILITY_ENABLED=false\n');
    expect([...byDefault.docker, ...explicit.docker, ...off.docker]).toEqual([]);
  });

  it('[prod:default-observability] prod:diagnostics generates the Grafana password if it is missing, starts the profile with telemetry and says the address, without printing the password', async () => {
    await env('OBSERVABILITY_ENABLED=false', 'PROD_GRAFANA_PORT=3555');

    const outcome = await prod('diagnostics');

    expect(outcome.code, outcome.stderr).toBe(0);
    expect(upCall(outcome)).toBe(withProfile());
    expect(outcome.stdout).toContain('Grafana at http://127.0.0.1:3555 (user admin).');
    expect(await grafanaPassword()).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(`${outcome.stdout}${outcome.stderr}`).not.toContain(await grafanaPassword());
  });
});
