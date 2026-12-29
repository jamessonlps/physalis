import { DocId, WorkspaceId } from '@physalis/contracts';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import * as Y from 'yjs';
import { z } from 'zod';
import { openTab, type Tab } from '../test-kit/tabs.ts';

const Config = z.object({
  port: z.int().positive(),
  origin: z.string(),
  token: z.string(),
  docs: z.array(z.object({ workspaceId: WorkspaceId, docItemId: DocId })).min(1),
  connections: z.int().positive(),
  minutes: z.number().positive(),
  editsPerSecond: z.number().positive().default(1),
});

const config = Config.parse(JSON.parse(await text(process.stdin)));

interface Connection {
  readonly tab: Tab;
  synced: boolean;
  edits: number;
  closed: string | null;
  refused: string | null;
}

const start = performance.now();
const connections: Connection[] = Array.from({ length: config.connections }, (_unused, index): Connection => {
  const doc = config.docs[index % config.docs.length] ?? config.docs[0];
  if (doc === undefined) throw new Error('no doc');
  const tab = openTab({ port: config.port, doc, token: config.token, origin: config.origin });
  const connection: Connection = { tab, synced: false, edits: 0, closed: null, refused: null };
  void tab.synced.then(() => {
    connection.synced = true;
  });
  void tab.closed.then((reason) => {
    connection.closed = reason;
  });
  void tab.denied.then((reason) => {
    connection.refused = reason;
  });
  return connection;
});

const PartWithElement = z.object({ insert: z.instanceof(Y.XmlText) });

function edit(connection: Connection, index: number): boolean {
  const content = connection.tab.document.get('content', Y.XmlText);
  const parts: unknown = content.toDelta();
  for (const part of z.array(z.unknown()).parse(parts)) {
    const element = PartWithElement.safeParse(part);
    if (!element.success) continue;
    element.data.insert.insert(element.data.insert.length, ` e${String(index % 10)}`);
    return true;
  }
  return false;
}

function snapshot(): Record<string, unknown> {
  const confirmed = connections.reduce((sum, connection) => sum + connection.tab.stateless.filter((message) => message.includes('stored')).length, 0);
  return {
    seconds: Math.round((performance.now() - start) / 1000),
    synced: connections.filter((connection) => connection.synced).length,
    edits: connections.reduce((sum, connection) => sum + connection.edits, 0),
    confirmedWrites: confirmed,
    closed: connections.filter((connection) => connection.closed !== null).map((connection) => connection.closed),
    refused: connections.filter((connection) => connection.refused !== null).map((connection) => connection.refused),
  };
}

const end = start + config.minutes * 60_000;
const intervalMs = 1000 / config.editsPerSecond;
let nextReport = performance.now() + 30_000;
let round = 0;
while (performance.now() < end) {
  const beginning = performance.now();
  round += 1;
  for (const connection of connections) {
    if (connection.synced && connection.closed === null && edit(connection, round)) connection.edits += 1;
  }
  if (performance.now() >= nextReport) {
    console.log(JSON.stringify({ at: 'collab', ...snapshot() }));
    nextReport += 30_000;
  }
  await sleep(Math.max(0, intervalMs - (performance.now() - beginning)));
}
await sleep(3000);
console.log(JSON.stringify({ at: 'collab-end', ...snapshot() }));
for (const connection of connections) connection.tab.destroy();
process.exit(0);
