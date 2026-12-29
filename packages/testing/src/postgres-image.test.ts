import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { POSTGRES_IMAGE, POSTGRES_INITDB_ARGS } from './postgres-image.ts';

function readFromRepo(path: string): string {
  return readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
}

function postgresServiceValue(composePath: string, key: string): string | undefined {
  const compose = readFromRepo(composePath);
  const block = new RegExp(`^  postgres:\\n((?:    .*\\n|\\n)+)`, 'm').exec(compose);
  const line = new RegExp(`^ {4,6}${key}: "?([^"\\n]+?)"?\\s*$`, 'm').exec(block?.[1] ?? '');
  return line?.[1];
}

const COMPOSES = ['infra/compose.yml', 'infra/prod/compose.yml'] as const;

describe('Postgres image', () => {
  it('[testing:image-with-pgvector] it is the pgvector image (pg18, exact tag and digest) and the same one in both composes', () => {
    expect(POSTGRES_IMAGE).toMatch(/^pgvector\/pgvector:\d+\.\d+\.\d+-pg18@sha256:[0-9a-f]{64}$/);
    for (const compose of COMPOSES) {
      expect(postgresServiceValue(compose, 'image'), compose).toBe(POSTGRES_IMAGE);
    }
  });

  it('[testing:builtin-locale-same-in-composes] the builtin initdb is the one in both composes and in the test servers', () => {
    expect(POSTGRES_INITDB_ARGS).toBe('--locale-provider=builtin --builtin-locale=C.UTF-8');
    for (const compose of COMPOSES) {
      expect(postgresServiceValue(compose, 'POSTGRES_INITDB_ARGS'), compose).toBe(POSTGRES_INITDB_ARGS);
    }
    const passed = {
      'test-postgres.ts': '.withEnvironment({ POSTGRES_INITDB_ARGS })',
      'postgres-server.ts': 'POSTGRES_INITDB_ARGS: `--auth-host=scram-sha-256 ${POSTGRES_INITDB_ARGS}`',
    };
    for (const [file, expected] of Object.entries(passed)) {
      const source = readFileSync(join(import.meta.dirname, file), 'utf8');
      expect(source, file).toContain(expected);
    }
  });
});
