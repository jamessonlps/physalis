import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_NODE_FLAGS } from './api-process.ts';

const REPO = resolve(import.meta.dirname, '../../..');
const read = (path: string): string => readFileSync(resolve(REPO, path), 'utf8');

const NODE_ONLY = ['--env-file-if-exists', '--watch'];
const SAVER = '--memory-saver-mode';

function v8FlagsOf(args: readonly string[]): string[] {
  const hook = args.indexOf('--import');
  if (hook === -1) throw new Error(`command without the hook: ${args.join(' ')}`);
  return args.slice(0, hook).filter((arg) => arg.startsWith('--') && !NODE_ONLY.includes(arg.split('=')[0] ?? arg));
}

const Scripts = z.object({ scripts: z.record(z.string(), z.string()) });

function script(name: string): string[] {
  const command = Scripts.parse(JSON.parse(read('apps/api/package.json'))).scripts[name];
  if (command === undefined) throw new Error(`no script ${name}`);
  const [node, ...args] = command.split(/\s+/);
  expect(node).toBe('node');
  return args;
}

function dockerfileCmds(): Map<string, string[]> {
  const cmds = new Map<string, string[]>();
  let stage = '';
  for (const line of read('infra/prod/Dockerfile').split('\n')) {
    const from = /^FROM \S+ AS (\S+)/.exec(line);
    if (from?.[1] !== undefined) stage = from[1];
    if (line.startsWith('CMD ')) cmds.set(stage, z.array(z.string()).parse(JSON.parse(line.slice(4))));
  }
  return cmds;
}

function cmdOfStage(stage: string): string[] {
  const cmd = dockerfileCmds().get(stage);
  if (cmd === undefined) throw new Error(`no CMD for stage ${stage}`);
  expect(cmd[0]).toBe('node');
  return cmd.slice(1);
}

function arrayAfter(text: string, marker: string): string[] {
  const start = text.indexOf(marker);
  if (start === -1) throw new Error(`no ${marker}`);
  const array = /\[([^\]]*)\]/.exec(text.slice(start + marker.length));
  if (array?.[1] === undefined) throw new Error(`no array after ${marker}`);
  return [...array[1].matchAll(/'([^']*)'/g)].map((m) => m[1] ?? '');
}

const opsArgs = (): string[] => arrayAfter(read('apps/ops/src/adapters/api-process.ts'), 'export const API_NODE_ARGS: readonly string[] =');
const e2eArgs = (name: string): string[] => arrayAfter(read('apps/web/e2e/environment.ts'), `function ${name}(`);

const PLACES: readonly (readonly [string, () => string[]])[] = [
  ['the start of apps/api/package.json', () => script('start')],
  ['the dev of apps/api/package.json', () => script('dev')],
  ['the CMD of the Dockerfile api stage', () => cmdOfStage('api')],
  ['the API_NODE_ARGS of ops', opsArgs],
  ['the startApi of the E2E', () => e2eArgs('startApi')],
];

describe('V8 flags of the API everywhere it starts', () => {
  it.each(PLACES)('[prove:api-flags-same-everywhere] %s carries the prove flags, no more and no fewer', (_name, args) => {
    expect(v8FlagsOf(args())).toEqual([...API_NODE_FLAGS]);
  });

  it('[prove:api-flags-same-everywhere] the worker and collab CMDs do not get --memory-saver-mode, nor do the E2E worker and collab', () => {
    for (const stage of ['worker', 'collab']) {
      const flags = v8FlagsOf(cmdOfStage(stage));
      expect(flags).toEqual(['--max-semi-space-size=8']);
      expect(flags.some((flag) => flag.startsWith(SAVER))).toBe(false);
    }
    const dockerfile = read('infra/prod/Dockerfile');
    expect(dockerfile.split(SAVER)).toHaveLength(2);
    for (const name of ['startWorker', 'startCollab']) {
      expect(e2eArgs(name).some((arg) => arg.startsWith(SAVER))).toBe(false);
    }
  });

  it.each(PLACES)('[prove:memory-saver-no-value] %s writes --memory-saver-mode without a value (Node rejects the flag with a value)', (_name, args) => {
    const withSaver = args().filter((arg) => arg.startsWith(SAVER));
    expect(withSaver).toEqual([SAVER]);
  });

  it('[prove:memory-saver-no-value] none of the files has the flag followed by "="', () => {
    const withValue = `${SAVER}=`;
    for (const file of ['apps/api/package.json', 'infra/prod/Dockerfile', 'apps/ops/src/adapters/api-process.ts', 'apps/web/e2e/environment.ts', 'apps/api/prove/api-process.ts']) {
      expect(read(file).includes(withValue), file).toBe(false);
    }
  });
});
