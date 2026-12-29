import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..', '..');
const READER = ['packages', 'core', 'src', 'modules/brain/persistence', 'graph-reader.ts'].join(sep);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage', '.turbo']);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    if (SKIPPED_DIRECTORIES.has(name)) return [];
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('[core:recursive-cte-only-in-graph-reader] recursive query only in the GraphReader', () => {
  it('[core:recursive-cte-only-in-graph-reader] no .ts file in packages or apps, outside graph-reader.ts and the tests, has WITH RECURSIVE', () => {
    const files = [...sourceFiles(join(ROOT, 'packages')), ...sourceFiles(join(ROOT, 'apps'))].map((path) => relative(ROOT, path));
    expect(files).toContain(READER);
    const offenders = files.filter((file) => file !== READER && /with\s+recursive/i.test(readFileSync(join(ROOT, file), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('[core:recursive-cte-only-in-graph-reader] the detector sees the expression in any case and across a line break', () => {
    for (const text of ['WITH RECURSIVE x AS (select 1)', 'with\n  recursive x', 'With   Recursive']) expect(/with\s+recursive/i.test(text)).toBe(true);
    expect(/with\s+recursive/i.test('with ordinality, recursive')).toBe(false);
  });
});
