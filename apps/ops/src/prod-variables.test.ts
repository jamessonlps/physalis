import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROD_GROUPS, PROD_KINDS, PROD_VARIABLES, variablesOf } from './prod-variables.ts';

const REPO_ROOT = join(import.meta.dirname, '..', '..', '..');

function composeReads(compose: string): { name: string; fallback: string | undefined }[] {
  return [...compose.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)(:-([^}]*))?[^}]*\}/g)].map((match) => ({ name: match[1] ?? '', fallback: match[3] }));
}

function shellReads(script: string): string[] {
  const direct = [...script.matchAll(/read_var ([A-Z][A-Z0-9_]*)/g)].map((match) => match[1] ?? '');
  const loop = /for name in ((?:[A-Z][A-Z0-9_]* ?)+); do/.exec(script)?.[1]?.trim().split(' ') ?? [];
  return [...direct, ...loop];
}

function notCited(text: string, names: readonly string[]): string[] {
  return names.filter((name) => !new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(text));
}

const names = PROD_VARIABLES.map((item) => item.name);

describe('[prod:variables-catalog] the catalog matches compose.yml, prod.sh and uso-diario.md', () => {
  it('[prod:variables-catalog] has unique names, known group and type, description and value consistent with the type', () => {
    expect(new Set(names).size).toBe(names.length);
    for (const item of PROD_VARIABLES) {
      expect(PROD_GROUPS, item.name).toContain(item.group);
      expect(PROD_KINDS, item.name).toContain(item.kind);
      expect(item.description.length, item.name).toBeGreaterThan(0);
      if (item.kind === 'generated' || item.kind === 'optional') expect(item.defaultValue, item.name).toBe('');
      if (item.kind === 'internal') expect(item.defaultValue, item.name).not.toBe('');
    }
    expect(variablesOf('Observability').map((item) => item.name)).toContain('GRAFANA_ADMIN_PASSWORD');
  });

  it('[prod:variables-catalog] every variable that compose.yml and prod.sh read is in the catalog, and every catalog one is read by one of the two', async () => {
    const compose = composeReads(await readFile(join(REPO_ROOT, 'infra/prod/compose.yml'), 'utf8'));
    const shell = shellReads(await readFile(join(REPO_ROOT, 'infra/prod/prod.sh'), 'utf8'));
    const read = new Set([...compose.map((item) => item.name), ...shell]);

    expect([...read].filter((name) => !names.includes(name)).sort()).toEqual([]);
    expect(names.filter((name) => !read.has(name)).sort()).toEqual([]);
    expect(shell).toEqual(expect.arrayContaining(['OBSERVABILITY_ENABLED', 'GRAFANA_ADMIN_PASSWORD', 'RECOVER_S3_ENDPOINT']));
  });

  it('[prod:variables-catalog] the compose default value (:-value) is the one of the catalog, and nothing in compose gives a value to a generated or optional variable', async () => {
    const compose = composeReads(await readFile(join(REPO_ROOT, 'infra/prod/compose.yml'), 'utf8'));
    for (const read of compose) {
      const item = PROD_VARIABLES.find((candidate) => candidate.name === read.name);
      if (read.fallback === undefined || read.fallback === '') continue;
      expect(item?.defaultValue, read.name).toBe(read.fallback);
      expect(item?.kind, read.name).not.toBe('generated');
      expect(item?.kind, read.name).not.toBe('optional');
    }
  });

  it('[prod:variables-catalog] docs/en/configuration.md cites every variable that is not internal', async () => {
    const doc = await readFile(join(REPO_ROOT, 'docs/en/configuration.md'), 'utf8');

    expect(
      notCited(
        doc,
        PROD_VARIABLES.filter((item) => item.kind !== 'internal').map((item) => item.name),
      ),
    ).toEqual([]);
  });

  it('[prod:variables-catalog] the checkers catch what is missing: a variable read outside the catalog, a name cited only as a prefix and a loop without the list', () => {
    expect(composeReads('A: ${NEW_VARIABLE:-1}\nB: $${DO_CONTAINER}\nC: ${OTHER:?msg (x)}')).toEqual([
      { name: 'NEW_VARIABLE', fallback: '1' },
      { name: 'OTHER', fallback: undefined },
    ]);
    expect(shellReads('x="$(read_var NAME_A)"\nfor name in RECOVER_A RECOVER_B; do\n')).toEqual(['NAME_A', 'RECOVER_A', 'RECOVER_B']);
    expect(shellReads('nothing')).toEqual([]);
    expect(notCited('uses PROD_GRAFANA_PORT and `APP_PORT`', ['APP_PORT', 'PROD_GRAFANA_PORT'])).toEqual([]);
    expect(notCited('only PROD_GRAFANA_PORT', ['APP_PORT'])).toEqual(['APP_PORT']);
  });
});
