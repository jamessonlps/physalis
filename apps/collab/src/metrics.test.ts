import { JOB_PAYLOAD_VERSION } from '@physalis/contracts';
import type { JobContext } from '@physalis/core';
import { METRIC_NAMES } from '@physalis/telemetry';
import { installMetrics } from '@physalis/telemetry/testing';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harness, memoryLog } from '../test-kit/harness.ts';
import { openTab, until, type Tab } from '../test-kit/tabs.ts';
import { createDocOpsHandler } from './operations.ts';

const servers = harness();
const tabs: Tab[] = [];
const installed = installMetrics();

afterEach(async () => {
  for (const opened of tabs.splice(0)) opened.destroy();
  await servers.stopAll();
});
afterAll(async () => {
  await installed.dispose();
});
beforeEach(() => {
  installed.reset();
});

const context = (): JobContext => ({ jobId: 'job-1', queue: 'doc-ops', attempt: 1, lastAttempt: false, signal: new AbortController().signal, log: memoryLog() });

describe('[collab:metric-connections] connections and operations', () => {
  it('[collab:metric-connections] the doc released by the guardian when it goes idle and the doc-ops operation with no tab at all leave the total at zero, never negative', async () => {
    let clock = 0;
    const { store, server, port } = await servers.start({ now: () => clock, idleUnloadMs: 1000 });
    const doc = store.addDoc({ projectionMd: 'Idle' });

    await server.keep(doc);
    clock += 1000;
    await server.sweep();
    expect(server.hocuspocus.getDocumentsCount()).toBe(0);
    const operation = store.addOperation(doc, 'No tab.');
    expect(await server.applyOperation(doc, operation)).toEqual({ kind: 'applied' });

    expect((await installed.collect()).points(METRIC_NAMES.collabConnections)).toEqual([]);
    const tab = openTab({ port, doc, token: store.addSession() });
    tabs.push(tab);
    await tab.synced;
    await until(async () => (await installed.collect()).total(METRIC_NAMES.collabConnections) === 1, 'the tab is counted');
    tab.destroy();
    await until(async () => (await installed.collect()).total(METRIC_NAMES.collabConnections) === 0, 'the tab leaves the count');
    clock += 1000;
    await server.sweep();
    expect((await installed.collect()).total(METRIC_NAMES.collabConnections)).toBe(0);
  });

  it('[collab:metric-connections] each tab that connects adds one connection, and each one that leaves takes one away', async () => {
    const { port, store } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Text' });
    const opened = [openTab({ port, doc, token: store.addSession() }), openTab({ port, doc, token: store.addSession() })];
    tabs.push(...opened);
    await Promise.all(opened.map((tab) => tab.synced));
    await until(async () => (await installed.collect()).total(METRIC_NAMES.collabConnections) === 2, 'both connections are counted');

    for (const tab of opened) tab.destroy();
    await until(async () => (await installed.collect()).total(METRIC_NAMES.collabConnections) === 0, 'both disconnections are counted');
  });

  it('[collab:metric-connections] an applied operation counts as applied, and one that fails (invalid Markdown, archived doc) counts as failed, without the text', async () => {
    const { store, server, log } = await servers.start();
    const doc = store.addDoc({ projectionMd: 'Beginning' });
    const handler = createDocOpsHandler({ store, server, log });
    const good = store.addOperation(doc, 'Text secret of the operation.');
    expect(await handler.execute({ version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: good.id }, context())).toBe('done');
    const bad = store.addOperation(doc, '[ref]: https://example.test');
    await handler.execute({ version: JOB_PAYLOAD_VERSION, workspaceId: doc.workspaceId, docItemId: doc.docItemId, operationId: bad.id }, context());

    const hidden = store.addDoc({ projectionMd: 'Archived', visible: false });
    const orphan = store.addOperation(hidden, 'Other.');
    await handler.execute({ version: JOB_PAYLOAD_VERSION, workspaceId: hidden.workspaceId, docItemId: hidden.docItemId, operationId: orphan.id }, context());

    const snapshot = await installed.collect();
    expect(snapshot.points(METRIC_NAMES.collabDocOps).map((point) => [point.attributes['physalis.outcome'], point.value]).sort()).toEqual([
      ['applied', 1],
      ['failed', 2],
    ]);
    expect(JSON.stringify(snapshot.points(METRIC_NAMES.collabDocOps))).not.toContain('secreto');
  });
});
