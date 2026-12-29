import { DOC_EDITOR_SCHEMA_VERSION } from '@physalis/contracts';
import * as Y from 'yjs';
import { repairBlockIds } from './block-ids.ts';

export interface SchemaMigration {
  readonly to: number;
  readonly describe: string;
  migrate(doc: Y.Doc): void;
}

export const SCHEMA_MIGRATION_ORIGIN = Symbol('physalis-schema-migration');

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [
  {
    to: 2,
    describe: 'id on every block',
    migrate: (doc) => {
      repairBlockIds(doc, SCHEMA_MIGRATION_ORIGIN);
    },
  },
];

export function assertMigrationRegistry(migrations: readonly SchemaMigration[], current: number): void {
  migrations.forEach((migration, index) => {
    if (migration.to !== index + 2) throw new RangeError(`migration out of order: expected ${String(index + 2)}, got ${String(migration.to)}`);
  });
  if (migrations.length !== current - 1) throw new RangeError(`the registry goes up to ${String(migrations.length + 1)}, but the current version is ${String(current)}`);
}

export interface UpgradeResult {
  readonly from: number;
  readonly to: number;
  readonly changed: boolean;
}

export class SchemaTooNewError extends Error {
  override readonly name = 'SchemaTooNewError';

  constructor() {
    super('the doc was written in a schema version newer than the one this collab supports');
  }
}

export function upgradeDocument(doc: Y.Doc, from: number, migrations: readonly SchemaMigration[] = SCHEMA_MIGRATIONS): UpgradeResult {
  const to = migrations.length + 1;
  if (from > to) throw new SchemaTooNewError();
  const before = Y.encodeStateVector(doc);
  for (const migration of migrations) {
    if (migration.to <= from) continue;
    doc.transact(() => {
      migration.migrate(doc);
    }, SCHEMA_MIGRATION_ORIGIN);
  }
  const after = Y.encodeStateVector(doc);
  return { from, to, changed: !Buffer.from(before).equals(Buffer.from(after)) };
}

assertMigrationRegistry(SCHEMA_MIGRATIONS, DOC_EDITOR_SCHEMA_VERSION);
