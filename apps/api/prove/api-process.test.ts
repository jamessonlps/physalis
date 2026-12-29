import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_NODE_FLAGS, apiNodeArgs } from './api-process.ts';

const packageJson = z
  .object({ scripts: z.record(z.string(), z.string()) })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8')));

const scriptTokens = (name: string): string[] => (packageJson.scripts[name] ?? '').split(/\s+/);
const v8Flags = (tokens: readonly string[]): string[] => tokens.filter((token) => token.startsWith('--max-') || token.startsWith('--memory-saver-mode'));

describe('API V8 flags', () => {
  it.each(['start', 'dev'])('the %s script starts with the same flags as the prove child API, no more and no fewer', (name) => {
    expect(v8Flags(scriptTokens(name))).toEqual([...API_NODE_FLAGS]);
    expect(v8Flags(apiNodeArgs(false))).toEqual([...API_NODE_FLAGS]);
    expect(v8Flags(apiNodeArgs(true))).toEqual([...API_NODE_FLAGS]);
  });

  it('the flag that holds the V8 young generation is among them', () => {
    expect(API_NODE_FLAGS).toContain('--max-semi-space-size=8');
  });

  it('[prove:memory-saver-in-api] the semi-space and then --memory-saver-mode without a value, before the hook, once each (with and without the probe)', () => {
    expect([...API_NODE_FLAGS]).toEqual(['--max-semi-space-size=8', '--memory-saver-mode']);
    for (const probe of [false, true]) {
      const args = apiNodeArgs(probe);
      const hook = args.indexOf('--import');
      for (const flag of API_NODE_FLAGS) {
        expect(args.filter((arg) => arg === flag)).toHaveLength(1);
        expect(args.indexOf(flag)).toBeLessThan(hook);
      }
      expect(args.indexOf('--max-semi-space-size=8')).toBeLessThan(args.indexOf('--memory-saver-mode'));
      expect(args.filter((arg) => arg.startsWith('--memory-saver-mode'))).toEqual(['--memory-saver-mode']);
    }
  });

  it.each(['start', 'dev'])('the %s script loads the same hook and the same entry point as the child API', (name) => {
    const tokens = scriptTokens(name);
    const args = apiNodeArgs(false);
    expect(tokens.slice(tokens.indexOf('--import'))).toEqual(args.slice(args.indexOf('--import')));
  });
});

describe('apiNodeArgs', () => {
  it('without the probe it neither asks for GC nor loads the heap-probe', () => {
    expect(apiNodeArgs(false)).toEqual([...API_NODE_FLAGS, '--import', './scripts/register-instrumentation.ts', 'src/main.ts']);
  });

  it('with the probe it asks for --expose-gc and loads the heap-probe after the hook', () => {
    expect(apiNodeArgs(true)).toEqual([
      ...API_NODE_FLAGS,
      '--expose-gc',
      '--import',
      './scripts/register-instrumentation.ts',
      '--import',
      './prove/heap-probe.ts',
      'src/main.ts',
    ]);
  });
});
