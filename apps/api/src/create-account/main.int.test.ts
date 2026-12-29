import { LoginResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, type TestDb } from '@physalis/testing';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContractApp, JSON_HEADERS, type ContractApp } from '../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../test-kit/fake-core.ts';

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));
const MAIN = 'src/create-account/main.ts';
const TIMEOUT_MS = 90_000;
const PASSWORD = 'real-password-generated-on-the-spot-123';

let testDb: TestDb;
let app: ContractApp;

beforeAll(async () => {
  testDb = await openTestDb();
  app = createContractApp(createCore(testDb.db), movableClock(new Date('2026-11-10T12:00:00.000Z')));
});

afterAll(async () => {
  await testDb.dispose();
});

function runMain(args: string[], stdin: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, ...args], { cwd: API_DIR, env: { PATH: process.env['PATH'] ?? '', DATABASE_URL: testDb.connectionString } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}

describe('[api:create-account-cli] the command against a real database', () => {
  it('[api:create-account-cli] creates the account through the entry point (with pnpm 12\'s leading `--` and --password-stdin), and it signs in through the API only with the new workspace', async () => {
    const email = `real-${crypto.randomUUID()}@example.test`;

    const result = await runMain(['--', '--email', email, '--name', 'Real Person', '--workspace', 'Real Home', '--password-stdin'], `${PASSWORD}\n`);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(new RegExp(`^Account created\\.\\nE-mail: ${email}\\nWorkspace: [0-9a-f-]{36}\\n$`));
    expect(result.stdout).not.toContain(PASSWORD);
    const login = await app.request('/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
    expect(login.status).toBe(200);
    const me = LoginResponse.parse(await login.json());
    expect(me.workspaces.map((workspace) => workspace.name)).toEqual(['Real Home']);
    expect(result.stdout).toContain(`Workspace: ${me.workspaces.map((workspace) => workspace.id).join('')}`);
  }, TIMEOUT_MS);

  it('[api:create-account-cli] a script with the renamed flags exits with code 1 and the hint, and creates no account', async () => {
    const email = `real-${crypto.randomUUID()}@example.test`;

    const result = await runMain(['--email', email, '--nome', 'Real Person', '--workspace', 'Real Home', '--senha-stdin'], `${PASSWORD}\n`);

    expect(result.code).toBe(1);
    expect(result.stdout).toContain('Unknown argument: --nome (renamed to --name)');
    expect(result.stdout).not.toContain(PASSWORD);
    const login = await app.request('/auth/login', { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password: PASSWORD }) });
    expect(login.status).toBe(401);
  }, TIMEOUT_MS);

  it('[api:create-account-cli] the same email again exits with code 1 and the message in Portuguese, without creating anything', async () => {
    const email = `real-${crypto.randomUUID()}@example.test`;
    await createCore(testDb.db).createAccount({ email, displayName: 'Real Person', workspaceName: 'Real Home', password: PASSWORD });

    const second = await runMain(['--email', email.toUpperCase(), '--name', 'Other', '--workspace', 'Other home', '--password-stdin'], `${PASSWORD}\n`);

    expect(second.code).toBe(1);
    expect(second.stdout).toBe('An account with that email already exists.\n');
    expect(second.stdout).not.toContain(PASSWORD);
  }, TIMEOUT_MS);
});
