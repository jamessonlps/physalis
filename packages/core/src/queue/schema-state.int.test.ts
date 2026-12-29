import { closedPortEndpoint, openTestDb, type TestDb } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { getRollbackPlans } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PersistenceError } from '../shared/persistence/index.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import { installQueueSchema } from './install.ts';
import { queueSchemaIsBehind, readQueueSchemaState, requiredQueueSchemaVersion } from './schema-state.ts';

let db: TestDb;
let emptyDb: TestDb;

beforeAll(async () => {
  db = await openTestDb();
  emptyDb = await openTestDb({ template: 'template0' });
});

afterAll(async () => {
  await emptyDb.dispose();
  await db.dispose();
});

describe('queue schema state (pg-boss)', () => {
  it('database without the queue schema: installed version null, and that does not call for a backup', async () => {
    const state = await readQueueSchemaState(emptyDb.connectionString);

    expect(state).toEqual({ installed: null, required: requiredQueueSchemaVersion() });
    expect(queueSchemaIsBehind(state)).toBe(false);
  });

  it('the template database (already with the queue installed) has the package version and is not behind', async () => {
    const state = await readQueueSchemaState(db.connectionString);

    expect(state.installed).toBe(state.required);
    expect(queueSchemaIsBehind(state)).toBe(false);
  });

  it('schema on an earlier version (undone by pg-boss own rollback plan) is behind, and the installer updates it', async () => {
    const required = requiredQueueSchemaVersion();
    await db.pool.query(getRollbackPlans(QUEUE_SCHEMA, required));

    const behind = await readQueueSchemaState(db.connectionString);
    expect(behind).toEqual({ installed: required - 1, required });
    expect(queueSchemaIsBehind(behind)).toBe(true);

    await installQueueSchema(db.connectionString, []);
    const after = await readQueueSchemaState(db.connectionString);
    expect(after.installed).toBe(required);
    expect(queueSchemaIsBehind(after)).toBe(false);
  });

  it('empty version table: installed version null', async () => {
    const scratch = await openTestDb();
    try {
      await scratch.pool.query(`DELETE FROM ${QUEUE_SCHEMA}.version`);

      const state = await readQueueSchemaState(scratch.connectionString);

      expect(state).toEqual({ installed: null, required: requiredQueueSchemaVersion() });
      expect(queueSchemaIsBehind(state)).toBe(false);
    } finally {
      await scratch.dispose();
    }
  });

  it('schema on a newer version than the package does not call for a backup', () => {
    expect(queueSchemaIsBehind({ installed: 99, required: 46 })).toBe(false);
  });

  it('unreachable database rejects with PersistenceError, without the password in the message', async () => {
    const password = `password-${randomBytes(9).toString('hex')}`;
    const port = new URL(await closedPortEndpoint()).port;

    const failure = await readQueueSchemaState(`postgres://physalis:${password}@127.0.0.1:${port}/physalis`).catch((caught: unknown) => caught);

    expect(failure).toBeInstanceOf(PersistenceError);
    expect(String(failure)).not.toContain(password);
  });
});
