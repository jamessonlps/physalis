import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER } from './migrate.ts';
import * as schemaIndex from './schema/index.ts';

interface Snapshot {
  id: string;
  tables: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSnapshot(value: unknown): value is Snapshot {
  return (
    isRecord(value) &&
    value['version'] === '7' &&
    value['dialect'] === 'postgresql' &&
    isRecord(value['tables']) &&
    typeof value['id'] === 'string' &&
    typeof value['prevId'] === 'string'
  );
}

function readJson(path: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return parsed;
}

function latestSnapshot(): { file: string; snapshot: Snapshot } {
  const journal = readJson(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'));
  if (!isRecord(journal) || !Array.isArray(journal['entries'])) throw new Error('The drizzle-kit journal has no entries list.');
  const last: unknown = journal['entries'].at(-1);
  if (!isRecord(last) || typeof last['tag'] !== 'string') throw new Error('The last journal entry has no tag.');
  const prefix = last['tag'].split('_')[0] ?? '';
  const file = `${prefix}_snapshot.json`;
  const snapshot = readJson(join(MIGRATIONS_FOLDER, 'meta', file));
  if (!isSnapshot(snapshot)) throw new Error(`${file} is not a drizzle-kit postgresql snapshot (version 7).`);
  return { file, snapshot };
}

function exportedTables(exports: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const value of Object.values(exports)) {
    if (is(value, PgTable)) {
      const config = getTableConfig(value);
      names.add(`${config.schema ?? 'public'}.${config.name}`);
    }
  }
  return [...names].sort();
}

describe('[db:schema-drift] schema exported by the index vs the latest drizzle-kit snapshot', () => {
  it('[db:schema-drift] the exported tables are the same set as the latest snapshot', () => {
    const { file, snapshot } = latestSnapshot();
    const inSnapshot = Object.keys(snapshot.tables).sort();
    const exported = exportedTables(schemaIndex);

    const missingFromIndex = inSnapshot.filter((name) => !exported.includes(name));
    const missingFromSnapshot = exported.filter((name) => !inSnapshot.includes(name));

    expect(
      missingFromIndex,
      `Tables in ${file} that schema/index.ts does not export (db:generate would DROP them): ${missingFromIndex.join(', ')}`,
    ).toEqual([]);
    expect(
      missingFromSnapshot,
      `Tables exported by schema/index.ts that ${file} does not have (db:generate needs a new migration): ${missingFromSnapshot.join(', ')}`,
    ).toEqual([]);
  });

  it('[db:schema-drift] the exported schema generates no migration against the latest snapshot', async () => {
    const { file, snapshot } = latestSnapshot();
    const current: unknown = generateDrizzleJson({ ...schemaIndex }, snapshot.id);

    const statements = await generateMigration(snapshot, current);

    expect(statements, `drizzle-kit would generate a migration against ${file}`).toEqual([]);
  });

  it('[db:schema-drift] the diff reports a DROP TABLE when a table leaves the exports', async () => {
    const { snapshot } = latestSnapshot();
    const withoutItems = Object.fromEntries(Object.entries(schemaIndex).filter(([name]) => name !== 'items'));
    const current: unknown = generateDrizzleJson(withoutItems, snapshot.id);

    const statements = await generateMigration(snapshot, current);

    expect(statements.some((statement) => /DROP TABLE "items"/.test(statement))).toBe(true);
  });
});
