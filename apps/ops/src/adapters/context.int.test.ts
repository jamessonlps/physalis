import { generateMasterKey } from '@physalis/backup';
import { migrateDatabase } from '@physalis/core';
import { createMemoryLog, queryRows, startOpsWorld, waitFor, type OpsWorld } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { openOpsContext } from './context.ts';

let world: OpsWorld;

beforeAll(async () => {
  world = await startOpsWorld('context');
  await generateMasterKey(world.keyFile);
}, 180_000);

afterAll(async () => {
  await world.stop();
});

describe('[ops:context] ops context', () => {
  it('[ops:context] without a readable master key, the context does not open and the error is only the code and the reason', { timeout: 120_000 }, async () => {
    const db = await world.server.createDatabase();
    const config = readOpsConfig(world.envFor(db, { BACKUP_MASTER_KEY_FILE: `${world.root}/does-not-exist` }));

    const error = await openOpsContext(config, createMemoryLog()).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: 'master_key_unreadable' });
    expect(String(error)).not.toContain(world.server.password);
  });

  it('[ops:context] an idle connection that the database drops goes to the log without bringing the process down, and the pool opens another one on the next query', { timeout: 120_000 }, async () => {
    const db = await world.server.createDatabase();
    await migrateDatabase(db.url);
    const log = createMemoryLog();
    const opened = await openOpsContext(readOpsConfig(world.envFor(db)), log);
    try {
      await opened.context.ops.readBackupStateForOps(new Date());

      await queryRows(db.url, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
      await waitFor(() => log.entries.some((entry) => entry.message === 'error on an idle database connection'), { timeoutMs: 30_000, intervalMs: 50, description: 'the warning of the dropped connection' });

      const state = await opened.context.ops.readBackupStateForOps(new Date());
      expect(state.overview.destination).toEqual({ kind: 'folder', path: '' });
      expect(log.entries.find((entry) => entry.message === 'error on an idle database connection')).toMatchObject({ level: 'error', fields: {} });
    } finally {
      await opened.close();
    }
  });
});
