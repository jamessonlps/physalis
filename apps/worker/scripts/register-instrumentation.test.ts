import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const WORKER_DIR = resolve(import.meta.dirname, '..');
const run = promisify(execFile);

const PROGRAM = `
import { Hook } from 'import-in-the-middle';
const wrapped = [];
Hook(['http', 'https', 'os', 'node:zlib', 'zod'], (_exports, name) => { wrapped.push(name); });
for (const specifier of ['node:http', 'node:https', 'node:os', 'node:zlib', 'zod']) await import(specifier);
console.log(JSON.stringify(wrapped.sort()));
`;

describe('register-instrumentation.ts (the hook that runs before the application)', () => {
  it('wraps only the instrumented modules (http and https, here) and leaves the rest of the process out', async () => {
    const { stdout } = await run(process.execPath, ['--import', './scripts/register-instrumentation.ts', '--input-type=module', '--eval', PROGRAM], { cwd: WORKER_DIR });
    expect(JSON.parse(stdout)).toEqual(['http', 'https']);
  });

  it('imports only the module list and import-in-the-middle, so OpenTelemetry does not load before the hook', () => {
    const source = readFileSync(resolve(WORKER_DIR, 'scripts/register-instrumentation.ts'), 'utf8');
    const imported = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    expect(imported).toEqual(['@physalis/telemetry/instrumented-modules', 'import-in-the-middle/register-hooks.mjs']);
    expect(source).not.toContain('@opentelemetry/');
  });
});
