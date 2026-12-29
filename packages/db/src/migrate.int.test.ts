import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openTestDb, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, migrate } from './migrate.ts';
import { workspaces } from './schema/index.ts';

let empty: TestDb;

beforeAll(async () => {
  empty = await openTestDb({ template: 'template0' });
});

afterAll(async () => {
  await empty.dispose();
});

async function publicTables(db: TestDb): Promise<string[]> {
  const result = await db.pool.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

function journalTags(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || !('entries' in parsed) || !Array.isArray(parsed.entries)) {
    throw new Error('The drizzle-kit journal has no entries list.');
  }
  return parsed.entries.map((entry: unknown) => {
    if (typeof entry === 'object' && entry !== null && 'tag' in entry && typeof entry.tag === 'string') return entry.tag;
    throw new Error('Journal entry without a tag.');
  });
}

async function appliedMigrations(db: TestDb): Promise<number> {
  const result = await db.pool.query<{ total: string }>('SELECT count(*) AS total FROM drizzle.__drizzle_migrations');
  return Number(result.rows[0]?.total);
}

describe('[db:migrate-empty] migrate', () => {
  it('[db:migrate-empty] applies all the migrations to an empty database, with the extensions and the search configuration', async () => {
    expect(await publicTables(empty)).toEqual([]);

    await migrate(empty);

    expect(await publicTables(empty)).toEqual([
      'activity',
      'actors',
      'agent_sessions',
      'ai_budgets',
      'ai_credentials',
      'ai_settings',
      'ai_usage',
      'attachments',
      'auth_sessions',
      'auth_throttle',
      'backup_runs',
      'backup_settings',
      'chat_conversations',
      'chat_doc_actions',
      'chat_doc_edits',
      'chat_messages',
      'chat_ratings',
      'chat_structure_actions',
      'chat_task_edits',
      'chat_task_proposals',
      'checklist_items',
      'checklists',
      'chunks',
      'comments',
      'connection_places',
      'connections',
      'doc_operations',
      'doc_version_authors',
      'doc_versions',
      'docs',
      'embedding_spaces',
      'eval_runs',
      'favorites',
      'field_defs',
      'field_lists',
      'field_options',
      'field_values',
      'files',
      'folders',
      'github_credentials',
      'golden_review_queue',
      'idempotency_keys',
      'import_jobs',
      'import_notes',
      'import_unresolved_links',
      'item_tags',
      'items',
      'links',
      'lists',
      'mcp_download_tickets',
      'mcp_upload_tickets',
      'mutation_plans',
      'notifications',
      'oauth_authorization_requests',
      'oauth_clients',
      'oauth_grants',
      'oauth_tokens',
      'projection_state',
      'ref_counters',
      'reminders',
      'spaces',
      'statuses',
      'tags',
      'task_pull_requests',
      'tasks',
      'user_identities',
      'users',
      'views',
      'workspace_members',
      'workspaces',
    ]);
    const extensions = await empty.pool.query<{ extname: string }>(
      `SELECT extname FROM pg_extension WHERE extname IN ('unaccent', 'pg_trgm', 'vector') ORDER BY extname`,
    );
    expect(extensions.rows.map((row) => row.extname)).toEqual(['pg_trgm', 'unaccent', 'vector']);
    const config = await empty.pool.query<{ cfgname: string }>(
      `SELECT cfgname FROM pg_ts_config WHERE cfgname IN ('physalis_pt', 'physalis_en') ORDER BY cfgname`,
    );
    expect(config.rows.map((row) => row.cfgname)).toEqual(['physalis_en', 'physalis_pt']);
  });

  it('[db:migrate-empty] running it again has no effect: no error, no repeated migration, no data loss', async () => {
    await migrate(empty);
    const before = await appliedMigrations(empty);
    expect(before).toBe(journalTags().length);
    await empty.db.insert(workspaces).values({ name: 'Survives the second round' });

    await expect(migrate(empty)).resolves.toBeUndefined();

    expect(await appliedMigrations(empty)).toBe(before);
    const rows = await empty.db.select({ name: workspaces.name }).from(workspaces);
    expect(rows).toEqual([{ name: 'Survives the second round' }]);
  });

  it('[db:position-collation] every fractional position orders by bytes, whatever the locale of the cluster', async () => {
    const columns = await empty.pool.query<{ table_name: string; collation_name: string | null }>(
      `SELECT table_name, collation_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'position' AND data_type = 'text' ORDER BY table_name`,
    );
    expect(columns.rows).toEqual(
      ['checklist_items', 'docs', 'field_options', 'folders', 'lists', 'spaces', 'statuses', 'tasks'].map((table) => ({ table_name: table, collation_name: 'C' })),
    );
  });

  it('each SQL migration in the folder is in the drizzle-kit journal', () => {
    const files = readdirSync(MIGRATIONS_FOLDER)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => name.replace(/\.sql$/, ''))
      .sort();
    expect(journalTags().sort()).toEqual(files);
  });
});
