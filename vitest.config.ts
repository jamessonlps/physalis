import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { configDefaults, coverageConfigDefaults, defineConfig } from 'vitest/config';

type CoverageScope = { include: string[]; exclude: string[] };

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function readScope(name: 'unit' | 'integration'): CoverageScope {
  const file: unknown = JSON.parse(readFileSync(join(import.meta.dirname, 'coverage-scopes.json'), 'utf8'));
  const entry: unknown = typeof file === 'object' && file !== null ? Object.entries(file).find(([key]) => key === name)?.[1] : undefined;
  if (typeof entry !== 'object' || entry === null) throw new Error(`coverage-scopes.json: missing ${name}`);
  const include: unknown = Object.entries(entry).find(([key]) => key === 'include')?.[1];
  const exclude: unknown = Object.entries(entry).find(([key]) => key === 'exclude')?.[1];
  if (!isStringList(include) || !isStringList(exclude)) throw new Error(`coverage-scopes.json: ${name} needs include and exclude lists`);
  return { include, exclude };
}

const scopeName = process.env['PHYSALIS_COVERAGE'];
const scope = scopeName === 'unit' || scopeName === 'integration' ? readScope(scopeName) : undefined;

export default defineConfig({
  root: import.meta.dirname,
  test: {
    coverage: {
      enabled: scope !== undefined,
      provider: 'v8',
      include: scope ? scope.include : [],
      exclude: [...coverageConfigDefaults.exclude, ...(scope?.exclude ?? []), '**/main.ts'],
      reportsDirectory: `coverage/${scopeName ?? 'unit'}`,
      reporter: ['text-summary', 'json-summary'],
      reportOnFailure: true,
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['{apps,packages}/**/*.test.ts'],
          exclude: [...configDefaults.exclude, '**/*.int.test.ts'],
          setupFiles: ['./packages/i18n/vitest.setup.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['{apps,packages}/**/*.int.test.ts'],
          globalSetup: ['./packages/testing/src/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
