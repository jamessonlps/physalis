import { createCoreFixture, openTestDb, seedAttachmentRow, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackupOps } from '../domain/port.ts';
import { createBackupOps } from '../../../create-core.ts';
import { readFileDigests } from './ops-restore.ts';

let testDb: TestDb;
let ops: BackupOps;
let workspaceId: string;
let actorId: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 5 });
  ops = createBackupOps(testDb.db);
  const fixture = await createCoreFixture(testDb.db, 'Backup attachments');
  workspaceId = fixture.workspaceId;
  actorId = fixture.actorId;
});

afterAll(async () => {
  await testDb.dispose();
});

describe('files in the backup snapshot', () => {
  it('[core:snapshot-list-files] lists only the available ones, with key, size and sha256, sorted by key and from the same photo as the counts', async () => {
    const first = await seedAttachmentRow(testDb.db, { workspaceId, actorId, bytes: Buffer.from('first attachment') });
    const second = await seedAttachmentRow(testDb.db, { workspaceId, actorId, bytes: Buffer.alloc(5000, 7) });
    await seedAttachmentRow(testDb.db, { workspaceId, actorId, state: 'pending' });

    const seen = await ops.withBackupSnapshot(async (snapshot) => {
      const late = await seedAttachmentRow(testDb.db, { workspaceId, actorId });
      return { snapshot, late };
    });

    expect(seen.snapshot.files).toEqual(
      [first, second]
        .map((file) => ({ key: file.key, sizeBytes: file.sizeBytes, sha256: file.sha256 }))
        .sort((a, b) => (a.key < b.key ? -1 : 1)),
    );
    expect(seen.snapshot.files.map((file) => file.key)).not.toContain(seen.late.key);
    expect(seen.snapshot.counts['public.files']).toBe(3);
    expect(seen.snapshot.files.every((file) => file.key.startsWith(`${workspaceId}/`))).toBe(true);

    const after = await ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.files.map((file) => file.key)));
    expect(after).toContain(seen.late.key);
    expect(after).toEqual([...after].sort());
  });

  it('[core:snapshot-no-files-table] a database from before the files schema gives an empty list', async () => {
    const legacy = await openTestDb({ template: 'template0' });
    try {
      await legacy.pool.query('CREATE SCHEMA drizzle');
      await legacy.pool.query('CREATE TABLE drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
      await legacy.pool.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)', ['a'.repeat(64), 1_700_000_000_000]);

      const snapshot = await createBackupOps(legacy.db).withBackupSnapshot((inside) => Promise.resolve(inside));

      expect(snapshot.files).toEqual([]);
      expect(Object.keys(snapshot.counts)).toEqual(['drizzle.__drizzle_migrations']);
    } finally {
      await legacy.dispose();
    }
  });

  it('[core:restored-database-files] readFileDigests returns only the available ones of a database, by key', async () => {
    const other = await openTestDb({ max: 3 });
    try {
      const fixture = await createCoreFixture(other.db, 'Another database');
      const mine = await seedAttachmentRow(other.db, { workspaceId: fixture.workspaceId, actorId: fixture.actorId, bytes: Buffer.from('content of the attachment') });
      const pending = await seedAttachmentRow(other.db, { workspaceId: fixture.workspaceId, actorId: fixture.actorId, state: 'pending' });

      const digests = await readFileDigests(other.connectionString);

      expect([...digests.keys()]).toEqual([mine.key]);
      expect(digests.get(mine.key)).toEqual({ sizeBytes: mine.sizeBytes, sha256: mine.sha256 });
      expect(digests.has(pending.key)).toBe(false);
      expect((await readFileDigests(testDb.connectionString)).size).toBeGreaterThan(0);
    } finally {
      await other.dispose();
    }
  });

  it('[core:restored-database-files] a database with no files returns the empty map', async () => {
    const empty = await openTestDb({ max: 2 });
    try {
      expect((await readFileDigests(empty.connectionString)).size).toBe(0);
    } finally {
      await empty.dispose();
    }
  });
});
