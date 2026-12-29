import { openTestDb, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let testDb: TestDb;
let emptyDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb();
  emptyDb = await openTestDb({ template: 'template0' });
});

afterAll(async () => {
  await emptyDb.dispose();
  await testDb.dispose();
});

async function firstRow(db: TestDb, text: string): Promise<Record<string, unknown>> {
  const result = await db.pool.query<Record<string, unknown>>(text);
  return result.rows[0] ?? {};
}

describe('test Postgres image', () => {
  it('[db:image-has-pgvector] the server is Postgres 18, vector can be created in an empty database and distance search sorts correctly; the template\'s migrated database already has it', async () => {
    expect(Number((await firstRow(emptyDb, 'SHOW server_version_num'))['server_version_num'])).toBeGreaterThanOrEqual(180000);
    expect(Number((await firstRow(emptyDb, 'SHOW server_version_num'))['server_version_num'])).toBeLessThan(190000);

    await emptyDb.pool.query('CREATE EXTENSION vector');
    await emptyDb.pool.query('CREATE TABLE sample (name text PRIMARY KEY, v vector(3) NOT NULL)');
    await emptyDb.pool.query(`INSERT INTO sample VALUES ('far', '[9,9,9]'), ('near', '[1,1,0.9]'), ('middle', '[3,3,3]')`);
    const nearest = await emptyDb.pool.query<{ name: string }>(`SELECT name FROM sample ORDER BY v <-> '[1,1,1]' LIMIT 3`);

    expect(nearest.rows.map((row) => row.name)).toEqual(['near', 'middle', 'far']);
    expect(await firstRow(testDb, `SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'vector'`)).toEqual({ n: 1 });
  });

  it('[db:locale-builtin] the test database uses the builtin locale provider and sorts text by code point', async () => {
    expect(await firstRow(testDb, `SELECT datlocprovider::text AS provider FROM pg_database WHERE datname = current_database()`)).toEqual({ provider: 'b' });

    const sorted = await testDb.pool.query<{ t: string }>(`SELECT t FROM (VALUES ('a'), ('Z'), ('é'), ('z'), ('B')) AS x(t) ORDER BY t`);

    expect(sorted.rows.map((row) => row.t)).toEqual(['B', 'Z', 'a', 'z', 'é']);
  });
});
