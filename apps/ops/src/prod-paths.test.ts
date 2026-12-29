import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PROD_SH = join(import.meta.dirname, '../../../infra/prod/prod.sh');

let sandbox: string;
let home: string;
let stubs: string;
let envFile: string;
let procVersion: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'physalis-prod-paths-'));
  home = join(sandbox, 'home');
  stubs = join(sandbox, 'bin');
  envFile = join(sandbox, 'proof.env');
  procVersion = join(sandbox, 'proc-version');
  await mkdir(home);
  await mkdir(stubs);
  await writeFile(envFile, 'POSTGRES_PASSWORD=any\n');
  await writeFile(procVersion, 'Linux version 6.8.0-generic (buildd@ubuntu) #1 SMP\n');
});

afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

async function stub(name: string, script: string): Promise<void> {
  const file = join(stubs, name);
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

const unameIs = (system: string) => stub('uname', `echo ${system}`);

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runPaths(extra: Record<string, string> = {}): Promise<Outcome> {
  const env = {
    PATH: `${stubs}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    PROD_PROJECT: 'physalis-prod-verify-paths',
    PROD_ENV_FILE: envFile,
    PROD_PROC_VERSION: procVersion,
    ...extra,
  };
  const result = spawnSync('/bin/bash', [PROD_SH, 'paths'], { env, encoding: 'utf8', timeout: 20_000 });
  return Promise.resolve({ code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr });
}

function paths(outcome: Outcome): { root: string; key: string } {
  expect(outcome.code, outcome.stderr).toBe(0);
  const lines = new Map(outcome.stdout.trimEnd().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)] as const));
  return { root: lines.get('BACKUP_HOST_DIR') ?? '', key: lines.get('BACKUP_KEY_FILE') ?? '' };
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

describe('[prod:defaults-by-system] the backup root and the master key per system', () => {
  it('[prod:defaults-by-system] macOS: ~/Physalis/backups (created) and ~/.config/physalis/prod/master-key, even with XDG_CONFIG_HOME; says where they are', async () => {
    await unameIs('Darwin');

    const outcome = await runPaths({ XDG_CONFIG_HOME: join(sandbox, 'xdg') });

    expect(paths(outcome)).toEqual({ root: join(home, 'Physalis/backups'), key: join(home, '.config/physalis/prod/master-key') });
    expect(await isDir(join(home, 'Physalis/backups'))).toBe(true);
    expect(outcome.stderr).toContain(`Backups root: ${join(home, 'Physalis/backups')}`);
    expect(outcome.stderr).toContain(`Master key: ${join(home, '.config/physalis/prod/master-key')}`);
  });

  it('[prod:defaults-by-system] Linux: the key in ${XDG_CONFIG_HOME:-~/.config}; the root in ~/Physalis/backups', async () => {
    await unameIs('Linux');

    expect(paths(await runPaths())).toEqual({ root: join(home, 'Physalis/backups'), key: join(home, '.config/physalis/prod/master-key') });
    expect(paths(await runPaths({ XDG_CONFIG_HOME: join(sandbox, 'xdg') }))).toEqual({
      root: join(home, 'Physalis/backups'),
      key: join(sandbox, 'xdg/physalis/prod/master-key'),
    });
  });

  it('[prod:defaults-by-system] WSL (by /proc/version) with cmd.exe: the root in the Windows profile, through wslpath; the key stays in Linux', async () => {
    await unameIs('Linux');
    await writeFile(procVersion, 'Linux version 5.15.153.1-microsoft-standard-WSL2 (root@1c602f52c2e4)\n');
    const profile = join(sandbox, 'mnt/c/Users/Person');
    await stub('cmd.exe', `printf 'C:\\\\Users\\\\Person\\r\\n'`);
    await stub('wslpath', `[ "$1" = -u ] && [ "$2" = 'C:\\Users\\Person' ] && echo '${profile}'`);

    const outcome = await runPaths();

    expect(paths(outcome)).toEqual({ root: join(profile, 'Physalis/backups'), key: join(home, '.config/physalis/prod/master-key') });
    expect(await isDir(join(profile, 'Physalis/backups'))).toBe(true);
    expect(outcome.stderr).not.toContain('Warning');
  });

  it('[prod:defaults-by-system] WSL (by WSL_DISTRO_NAME) without cmd.exe: the root in the Linux home, with the warning that it does not show up in Windows', async () => {
    await unameIs('Linux');

    const outcome = await runPaths({ WSL_DISTRO_NAME: 'Ubuntu' });

    expect(paths(outcome)).toEqual({ root: join(home, 'Physalis/backups'), key: join(home, '.config/physalis/prod/master-key') });
    expect(outcome.stderr).toContain('Warning: could not find the Windows profile');
    expect(outcome.stderr).toContain('does not show up in Windows');
  });

  it('[prod:defaults-by-system] Git Bash, MSYS and Cygwin are refused with "use o WSL", without creating anything', async () => {
    for (const system of ['MINGW64_NT-10.0-22631', 'MSYS_NT-10.0', 'CYGWIN_NT-10.0']) {
      await unameIs(system);
      const outcome = await runPaths();
      expect(outcome.code, system).toBe(1);
      expect(outcome.stderr).toContain('use WSL');
      expect(outcome.stdout).toBe('');
    }
    expect(await isDir(join(home, 'Physalis'))).toBe(false);
  });

  it('[prod:defaults-by-system] the environment file decides: its paths (with ~ expanded) apply instead of the defaults', async () => {
    await unameIs('Darwin');
    await writeFile(envFile, 'BACKUP_HOST_DIR=~/Documents/backups\nBACKUP_KEY_FILE="/opt/keys/physalis"\n');

    expect(paths(await runPaths())).toEqual({ root: join(home, 'Documents/backups'), key: '/opt/keys/physalis' });
    expect(await isDir(join(home, 'Documents/backups'))).toBe(true);
  });

  it.each([
    ['the key inside the root', 'BACKUP_HOST_DIR=~/backups\nBACKUP_KEY_FILE=~/backups/master-key\n', 'The master key cannot be inside the backups root'],
    ['the root equal to the home', 'BACKUP_HOST_DIR=~\n', 'cannot be the whole home'],
    ['the root equal to the home, with a trailing slash', 'BACKUP_HOST_DIR=~/\n', 'cannot be the whole home'],
    ['the root equal to /', 'BACKUP_HOST_DIR=/\n', 'cannot be the system root'],
    ['the root inside the key folder', 'BACKUP_HOST_DIR=~/.config/physalis/prod/backups\n', 'cannot be inside the master key folder'],
    ['a relative root', 'BACKUP_HOST_DIR=backups\n', 'BACKUP_HOST_DIR must be an absolute path'],
    ['a relative key', 'BACKUP_KEY_FILE=key\n', 'BACKUP_KEY_FILE must be an absolute path'],
    ['the key in /mnt', 'BACKUP_KEY_FILE=/mnt/c/key\n', 'never in /mnt'],
  ])('[prod:defaults-by-system] refuses %s, without creating the root', async (_case, content, message) => {
    await unameIs('Linux');
    await writeFile(envFile, content);

    const outcome = await runPaths();

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain(message);
    expect(outcome.stdout).toBe('');
    expect(await isDir(join(home, 'backups'))).toBe(false);
  });

  it('[prod:defaults-by-system] the guards compare the real paths: a link to the key folder or to the home is refused', async () => {
    await unameIs('Darwin');
    await mkdir(join(home, '.config/physalis/prod'), { recursive: true });
    await symlink(join(home, '.config/physalis/prod'), join(home, 'key-shortcut'));
    await symlink(home, join(sandbox, 'home-shortcut'));

    await writeFile(envFile, 'BACKUP_HOST_DIR=~/key-shortcut/backups\n');
    const inKeyFolder = await runPaths();
    await writeFile(envFile, `BACKUP_HOST_DIR=${join(sandbox, 'home-shortcut')}\n`);
    const wholeHome = await runPaths();

    expect(inKeyFolder.code).toBe(1);
    expect(inKeyFolder.stderr).toContain('cannot be inside the master key folder');
    expect(wholeHome.code).toBe(1);
    expect(wholeHome.stderr).toContain('cannot be the whole home');
  });
});

describe('[prod:paths-no-dot-dot] the guards are not fooled by . and .. nor by a link to /mnt', () => {
  it.each([
    ['a root that returns to the home through a segment that does not exist', 'BACKUP_HOST_DIR=~/does-not-exist/..\n', 'BACKUP_HOST_DIR cannot have . or .. segments'],
    ['a root with . in the middle', 'BACKUP_HOST_DIR=~/./backups\n', 'BACKUP_HOST_DIR cannot have . or .. segments'],
    ['a key with .. in the middle', 'BACKUP_KEY_FILE=~/does-not-exist/../master-key\n', 'BACKUP_KEY_FILE cannot have . or .. segments'],
  ])('[prod:paths-no-dot-dot] refuses %s, without creating anything', async (_case, content, message) => {
    await unameIs('Linux');
    await writeFile(envFile, content);

    const outcome = await runPaths();

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain(message);
    expect(outcome.stdout).toBe('');
    expect(await isDir(join(home, 'does-not-exist'))).toBe(false);
    expect(await isDir(join(home, 'backups'))).toBe(false);
  });

  it('[prod:paths-no-dot-dot] refuses the key that reaches /mnt through a link (even if the target does not exist yet)', async () => {
    await unameIs('Linux');
    await symlink('/mnt/c/Users/person/keys', join(home, 'shortcut-to-keys'));
    await writeFile(envFile, 'BACKUP_KEY_FILE=~/shortcut-to-keys/master-key\n');

    const outcome = await runPaths();

    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toContain('never in /mnt');
    expect(outcome.stdout).toBe('');
    expect(await isDir(join(home, 'Physalis/backups'))).toBe(false);
  });
});
