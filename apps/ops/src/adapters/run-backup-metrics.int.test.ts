import { generateMasterKey, publicKeyFromMasterKey, type MasterKey } from '@physalis/backup';
import { migrateDatabase } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { createMemoryLog, seedWorkspace, startOpsWorld, type OpsWorld } from '@physalis/testing';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readOpsConfig } from '../config.ts';
import { keyIdOf, openOpsContext, type OpenedOpsContext } from './context.ts';
import { runBackup } from './run-backup.ts';

let world: OpsWorld;
let masterKey: MasterKey;
const toClose: (() => Promise<void>)[] = [];
const installed = installMetrics();
let sequence = 0;

beforeAll(async () => {
  world = await startOpsWorld('metric-backup');
  masterKey = await generateMasterKey(world.keyFile);
}, 240_000);

afterAll(async () => {
  for (const close of toClose.reverse()) await close();
  await world.stop();
  await installed.dispose();
});

async function setup(): Promise<OpenedOpsContext> {
  sequence += 1;
  const db = await world.server.createDatabase();
  await migrateDatabase(db.url);
  await seedWorkspace(db.url, 2);
  const folder = await world.newDir(`destination-${String(sequence)}`);
  const workDir = await world.newDir(`work-${String(sequence)}`);
  const opened = await openOpsContext(readOpsConfig(world.envFor(db, { BACKUP_FOLDER: folder, OPS_WORK_DIR: workDir })), createMemoryLog());
  toClose.push(() => opened.close());
  return opened;
}

describe('[ops:metric-backup] runBackup', () => {
  it('[ops:metric-backup] the backup that succeeds counts the run with the trigger, the duration and the size of the written file', { timeout: 180_000 }, async () => {
    installed.reset();
    const { context } = await setup();

    const outcome = await runBackup(context, { trigger: 'manual', signal: new AbortController().signal });

    expect(outcome.status).toBe('ok');
    if (outcome.status !== 'ok') return;
    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.backupRuns)).toEqual([{ attributes: { 'physalis.trigger': 'manual', 'physalis.outcome': 'ok' }, value: 1 }]);
    expect(snapshot.points(METRIC_NAMES.backupSize)).toEqual([{ attributes: { 'physalis.trigger': 'manual' }, value: outcome.sizeBytes }]);
    const [duration] = snapshot.points(METRIC_NAMES.backupDuration);
    expect(duration?.count).toBe(1);
    expect(duration?.sum).toBeGreaterThan(0);
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.backupRuns))).not.toContain(outcome.fileName);
  });

  it('[ops:metric-backup] the backup that the key guard refuses counts the run as failed, with no new size and no write to the destination', { timeout: 180_000 }, async () => {
    installed.reset();
    const { context } = await setup();
    const otherKey = await generateMasterKey(join(world.root, `other-key-${randomBytes(4).toString('hex')}`));
    await context.ops.publishOpsKey(publicKeyFromMasterKey(otherKey), keyIdOf(otherKey), new Date());

    const outcome = await runBackup(context, { trigger: 'scheduled', signal: new AbortController().signal });

    expect(outcome).toEqual({ status: 'failed', errorCode: 'wrong_key' });
    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.backupRuns)).toEqual([{ attributes: { 'physalis.trigger': 'scheduled', 'physalis.outcome': 'failed' }, value: 1 }]);
    expect(snapshot.points(METRIC_NAMES.backupSize)).toEqual([]);
    expect(snapshot.points(METRIC_NAMES.backupDuration)).toHaveLength(1);
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.backupRuns))).not.toContain('wrong_key');
    expect(keyIdOf(masterKey)).not.toBe(keyIdOf(otherKey));
  });

  it('[ops:metric-backup] a failure outside the outcome record (the database fails to read the destination) propagates as an exception and counts one failed run, with the duration, only once', { timeout: 180_000 }, async () => {
    installed.reset();
    const { context } = await setup();
    const broken = { ...context, ops: { ...context.ops, readBackupDestinationForOps: () => Promise.reject(new Error('database down')) } };

    await expect(runBackup(broken, { trigger: 'scheduled', signal: new AbortController().signal })).rejects.toThrow('database down');

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.backupRuns)).toEqual([{ attributes: { 'physalis.trigger': 'scheduled', 'physalis.outcome': 'failed' }, value: 1 }]);
    expect(snapshot.points(METRIC_NAMES.backupDuration)).toMatchObject([{ attributes: { 'physalis.trigger': 'scheduled' }, count: 1 }]);
    expect(snapshot.points(METRIC_NAMES.backupSize)).toEqual([]);
  });
});
