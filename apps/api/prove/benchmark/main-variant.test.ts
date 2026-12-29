import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { variantOfMain } from './main-variant.ts';

const SRC = '/repo/apps/api/src';
const MAIN = [
  "import { createAiRuntime } from '@physalis/ai';",
  "import { openCore } from '@physalis/core';",
  "import { createApp } from './app.ts';",
  "import { readEnv } from './env.ts';",
  '',
  'const env = readEnv(process.env);',
].join('\n');

describe('[bench:import-order] main.ts variant', () => {
  it('[bench:import-order] swaps only the two import lines (@physalis/ai right after ./app.ts) and rewrites the ./x ones', () => {
    expect(variantOfMain(MAIN, `${SRC}/`).split('\n')).toEqual([
      "import { openCore } from '@physalis/core';",
      `import { createApp } from '${SRC}/app.ts';`,
      "import { createAiRuntime } from '@physalis/ai';",
      `import { readEnv } from '${SRC}/env.ts';`,
      '',
      'const env = readEnv(process.env);',
    ]);
  });

  it('[bench:import-order] the real main.ts generates the variant with the same lines, with no relative import left over', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../src/main.ts'), 'utf8');
    const variant = variantOfMain(source, SRC);
    expect(variant.split('\n').sort()).toEqual(source.split('\n').map((line) => line.replace(/ from '\.\/([^']+)';$/, ` from '${SRC}/$1';`)).sort());
    expect(variant).not.toMatch(/ from '\.\//);
    const lines = variant.split('\n');
    expect(lines.findIndex((line) => line.includes("'@physalis/ai'"))).toBe(lines.findIndex((line) => line.includes(`'${SRC}/app.ts'`)) + 1);
  });

  it('[bench:import-order] a missing line, or an already swapped order, is rejected', () => {
    expect(() => variantOfMain(MAIN.replace("from '@physalis/ai'", "from '@physalis/other'"), SRC)).toThrow("'@physalis/ai'");
    expect(() => variantOfMain(MAIN.replace("from './app.ts'", "from './application.ts'"), SRC)).toThrow("'./app.ts'");
    const reordered = variantOfMain(MAIN, SRC).replace(`'${SRC}/app.ts'`, "'./app.ts'");
    expect(() => variantOfMain(reordered, SRC)).toThrow('already imports');
  });
});
