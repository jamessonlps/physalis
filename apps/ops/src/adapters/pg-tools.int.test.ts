import { BackupError } from '@physalis/backup';
import { migrateDatabase, openBackupOps } from '@physalis/core';
import { queryRows, SEEDED_VECTOR, seedEmbeddedChunk, seedWorkspace, startOpsWorld, type OpsWorld, type ServerDatabase } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgTools, type PgConnection, type PgTools } from './pg-tools.ts';

let world: OpsWorld;
let source: ServerDatabase;

beforeAll(async () => {
  world = await startOpsWorld('pg-tools');
  source = await world.server.createDatabase();
  await migrateDatabase(source.url);
  await seedWorkspace(source.url, 3);
}, 180_000);

afterAll(async () => {
  await world.stop();
});

const SLOW = { timeout: 120_000 };
const neverAborted = () => new AbortController().signal;

function connection(database: ServerDatabase, password = world.server.password): PgConnection {
  return { host: world.server.host, port: world.server.port, user: world.server.user, password, database: database.name };
}

function dockerTools(database: ServerDatabase, password?: string): PgTools {
  return createPgTools({ kind: 'docker', container: world.server.containerId }, connection(database, password));
}

async function dumpSource(tools: PgTools, database: ServerDatabase = source): Promise<Buffer> {
  const opened = openBackupOps(database.url);
  try {
    return await opened.ops.withBackupSnapshot(async (snapshot) => {
      const chunks: Buffer[] = [];
      for await (const chunk of tools.dump({ snapshot: snapshot.snapshotId, signal: neverAborted() })) chunks.push(chunk);
      return Buffer.concat(chunks);
    });
  } finally {
    await opened.close();
  }
}

async function stubDir(name: string, script: string): Promise<string> {
  const dir = await world.newDir(name);
  await writeFile(join(dir, 'pg_dump'), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, 'pg_dump'), 0o755);
  return dir;
}

async function drain(chunks: AsyncIterable<Buffer>): Promise<void> {
  for await (const chunk of chunks) expect(chunk.length).toBeGreaterThan(0);
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('should fail');
}

describe('[ops:pg-tools] pg_dump and pg_restore', () => {
  it('[ops:pg-tools] in docker mode the pg_dump is the version of the server and dumps the whole database in the snapshot, and pg_restore restores it into an empty database', SLOW, async () => {
    const tools = dockerTools(source);
    expect(await tools.dumpVersion(neverAborted())).toMatch(/^pg_dump \(PostgreSQL\) 18\./);

    const dump = await dumpSource(tools);

    expect(dump.subarray(0, 5).toString('latin1')).toBe('PGDMP');
    const target = await world.server.createDatabase();
    const file = join(world.root, 'restore.dump');
    await writeFile(file, dump);
    await dockerTools(target).restore({ inputPath: file, signal: neverAborted() });
    const opened = openBackupOps(target.url);
    try {
      const restored = await opened.ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.counts));
      const original = openBackupOps(source.url);
      try {
        expect(restored).toEqual(await original.ops.withBackupSnapshot((snapshot) => Promise.resolve(snapshot.counts)));
      } finally {
        await original.close();
      }
      expect(restored['public.tasks']).toBe(3);
    } finally {
      await opened.close();
    }
  });

  it('[ops:restore-with-vector] the pg_dump of a database with a chunk and a vector, restored by pg_restore into an empty database, brings back the vector extension and the same vector', SLOW, async () => {
    const withVector = await world.server.createDatabase();
    await migrateDatabase(withVector.url);
    const seeded = await seedEmbeddedChunk(withVector.url);
    const dump = await dumpSource(dockerTools(withVector), withVector);

    const target = await world.server.createDatabase();
    const file = join(world.root, 'restore-vector.dump');
    await writeFile(file, dump);
    expect(await queryRows(target.url, `SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'vector'`)).toEqual([{ n: 0 }]);
    await dockerTools(target).restore({ inputPath: file, signal: neverAborted() });

    expect(await queryRows(target.url, `SELECT count(*)::int AS n FROM pg_extension WHERE extname = 'vector'`)).toEqual([{ n: 1 }]);
    const restored = await queryRows(target.url, 'SELECT embedding::text AS embedding, vector_dims(embedding) AS dims FROM chunks WHERE id = $1', [seeded.chunkId]);
    expect(restored).toEqual([{ embedding: `[${SEEDED_VECTOR.join(',')}]`, dims: 3 }]);
    const nearest = await queryRows(target.url, `SELECT id FROM chunks ORDER BY embedding <-> '[0.25,-0.5,1.5]' LIMIT 1`);
    expect(nearest).toEqual([{ id: seeded.chunkId }]);
  });

  it('[ops:pg-error-no-secret] the wrong password gives pg_dump_failed with the output of the tool filtered: neither the password, nor the URL, nor the host', SLOW, async () => {
    const wrong = `wrong-${randomBytes(8).toString('hex')}`;
    const tools = dockerTools(source, wrong);

    const error = await rejection(
      drain(tools.dump({ snapshot: '00000000-00000000-0', signal: neverAborted() })),
    );

    expect(error).toBeInstanceOf(BackupError);
    expect(error).toMatchObject({ code: 'pg_dump_failed' });
    expect(error.message).toContain('password authentication failed');
    for (const secret of [wrong, world.server.password, 'postgres://', source.url, String(world.server.port)]) {
      expect(error.message).not.toContain(secret);
      expect(String(error.stack)).not.toContain(secret);
    }
  });

  it('[ops:backup-pg-dump-version] in direct mode, the version comes from the executable in the configured folder, and only it is called (never the one from the host)', SLOW, async () => {
    const dir = await stubDir('stub-version', 'echo "pg_dump (PostgreSQL) 16.15 (Ubuntu)"');
    const tools = createPgTools({ kind: 'direct', binDir: dir }, connection(source));

    expect(await tools.dumpVersion(neverAborted())).toBe('pg_dump (PostgreSQL) 16.15 (Ubuntu)');
  });

  it('[ops:pg-error-no-secret] what the tool writes to the error goes through the filter: the password and the URLs are removed, and the exit code becomes pg_dump_failed', SLOW, async () => {
    const dir = await stubDir('stub-error', `echo "failed to connect with $PGPASSWORD at postgres://u:$PGPASSWORD@host/db" >&2\nexit 1`);
    const tools = createPgTools({ kind: 'direct', binDir: dir }, connection(source));

    const error = await rejection(tools.dumpVersion(neverAborted()));

    expect(error).toMatchObject({ code: 'pg_dump_failed' });
    expect(error.message).toBe('pg_dump failed: failed to connect with [hidden] at [url]');
  });

  it('[ops:pg-error-no-secret] the password goes in the child process environment and never on the command line', SLOW, async () => {
    const log = join(world.root, 'argv.log');
    const dir = await stubDir('stub-argv', `echo "$@" > ${log}\necho "pgpassword=$PGPASSWORD" >> ${log}\necho "pg_dump (PostgreSQL) 18.4"`);
    const tools = createPgTools({ kind: 'direct', binDir: dir }, connection(source));
    await tools.dumpVersion(neverAborted());
    await drain(tools.dump({ snapshot: '00000003-0000001B-1', signal: neverAborted() }));

    const lines = (await readFile(log, 'utf8')).trim().split('\n');

    expect(lines[0]).toBe(`-h ${world.server.host} -p ${String(world.server.port)} -U ${world.server.user} -d ${source.name} -Fc --no-owner --no-privileges --snapshot 00000003-0000001B-1`);
    expect(lines[0]).not.toContain(world.server.password);
    expect(lines[1]).toBe(`pgpassword=${world.server.password}`);
  });

  it('[ops:pg-error-no-secret] an executable that does not exist gives pg_dump_failed without the cause from the system', SLOW, async () => {
    const tools = createPgTools({ kind: 'direct', binDir: join(world.root, 'does-not-exist') }, connection(source));

    const version = await rejection(tools.dumpVersion(neverAborted()));
    const dump = await rejection(
      (async () => {
        await drain(tools.dump({ snapshot: '00000003-0000001B-1', signal: neverAborted() }));
      })(),
    );

    for (const error of [version, dump]) {
      expect(error).toMatchObject({ code: 'pg_dump_failed' });
      expect(error.message).toBe('pg_dump failed: the tool could not be run');
    }
  });

  it('[ops:pg-tools] cancelling kills the child process right away and the error is the one from the cancellation, not a pg_dump_failed', SLOW, async () => {
    const dir = await stubDir('stub-slow', 'exec sleep 120');
    const tools = createPgTools({ kind: 'direct', binDir: dir }, connection(source));
    const controller = new AbortController();
    const dumping = rejection(drain(tools.dump({ snapshot: '00000003-0000001B-1', signal: controller.signal })));

    controller.abort();
    const error = await dumping;

    expect(error.name).toBe('AbortError');
    expect(error).not.toBeInstanceOf(BackupError);
  });

  it('[ops:pg-tools] a pg_restore that exits before reading all of its input gives pg_restore_failed, with the output filtered, even with the write to its input broken', SLOW, async () => {
    const garbage = join(world.root, 'garbage.dump');
    await writeFile(garbage, randomBytes(32 * 1024 * 1024));
    const target = await world.server.createDatabase();

    const error = await rejection(dockerTools(target).restore({ inputPath: garbage, signal: neverAborted() }));

    expect(error).toMatchObject({ code: 'pg_restore_failed' });
    expect(error.message).toMatch(/^pg_restore failed: pg_restore: error:/);
    expect(error.message).not.toContain(world.server.password);
  });
});
