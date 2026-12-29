import { createConnection, type DbConnection } from '@physalis/db';
import { openTestDb, type TestDb } from '@physalis/testing';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createCore } from '../../create-core.ts';
import { ping } from './ping.ts';

const Address = z.object({ port: z.number() });

let testDb: TestDb;

beforeAll(async () => {
  testDb = await openTestDb({ max: 1 });
});

afterAll(async () => {
  await testDb.dispose();
});

function urlOf(port: number): string {
  return `postgres://user:password-that-does-not-count@127.0.0.1:${String(port)}/physalis`;
}

async function silentServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => { resolve(); }));
  return {
    port: Address.parse(server.address()).port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    },
  };
}

async function freezableProxy(target: URL): Promise<{ port: number; freeze: () => void; close: () => Promise<void> }> {
  let frozen = false;
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    sockets.add(client);
    sockets.add(upstream);
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
    client.on('data', (chunk) => {
      if (!frozen) upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      if (!frozen) client.write(chunk);
    });
    client.on('close', () => { upstream.destroy(); });
    upstream.on('close', () => { client.destroy(); });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => { resolve(); }));
  return {
    port: Address.parse(server.address()).port,
    freeze: () => {
      frozen = true;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => { resolve(); }));
    },
  };
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => { resolve(); }));
  const { port } = Address.parse(server.address());
  await new Promise<void>((resolve) => server.close(() => { resolve(); }));
  return port;
}

describe('[core:ping] the database responds', () => {
  it('[core:ping] against the test database returns ok, and again right after (the connection goes back to the pool)', async () => {
    expect(await ping(testDb.db, 2000)).toBe('ok');
    expect(await ping(testDb.db, 2000)).toBe('ok');
  });

  it('[core:ping] the core mounted over the database exposes the same ping, with the deadline the API passes', async () => {
    expect(await createCore(testDb.db).ping(2000)).toBe('ok');
  });
});

describe('[core:ping-no-database] the database does not answer', () => {
  it('[core:ping-no-database] against a URL that accepts the connection and does not answer, returns unavailable within the deadline', async () => {
    const silent = await silentServer();
    const connection: DbConnection = createConnection(urlOf(silent.port), { max: 1 });
    try {
      const started = Date.now();

      const result = await ping(connection.db, 300);

      expect(result).toBe('unavailable');
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      await silent.close();
      await connection.close();
    }
  });

  it('[core:ping-no-database] against a closed port (connection refused), returns unavailable without throwing or bringing the driver message', async () => {
    const connection = createConnection(urlOf(await closedPort()), { max: 1 });
    try {
      await expect(ping(connection.db, 2000)).resolves.toBe('unavailable');
    } finally {
      await connection.close();
    }
  });

  it('[core:ping-no-database] with the whole pool busy, the deadline also applies to getting the connection, and the ping returns ok again when it is released', async () => {
    const held = await testDb.pool.connect();
    try {
      const started = Date.now();

      expect(await ping(testDb.db, 300)).toBe('unavailable');
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      held.release();
    }

    expect(await ping(testDb.db, 2000)).toBe('ok');
  });
});

describe('[core:ping-cancel] the probe does not stack queries and discards the connection that overruns', () => {
  it('[core:ping-cancel] with the pool of one connection stuck, twenty simultaneous pings return unavailable within the deadline, only one probe waits for the pool and nothing stays pending afterwards', async () => {
    const held = await testDb.pool.connect();
    let released = false;
    try {
      const started = Date.now();

      const results = await Promise.all(Array.from({ length: 20 }, () => ping(testDb.db, 300)));

      expect(results).toEqual(Array.from({ length: 20 }, () => 'unavailable'));
      expect(Date.now() - started).toBeLessThan(1500);
      expect(testDb.pool.waitingCount).toBe(1);

      held.release();
      released = true;
      await vi.waitFor(() => {
        expect(testDb.pool.waitingCount).toBe(0);
      });
    } finally {
      if (!released) held.release();
    }

    await vi.waitFor(async () => {
      const { rows } = await testDb.pool.query<{ pending: string }>(
        `select count(*)::text as pending from pg_stat_activity
          where datname = current_database() and pid <> pg_backend_pid() and state <> 'idle' and query = 'select 1'`,
      );
      expect(rows[0]?.pending).toBe('0');
    });
    expect(await ping(testDb.db, 2000)).toBe('ok');
  });

  it('[core:ping-cancel] a query that overruns the deadline gives unavailable and the connection is discarded, not returned to the pool', async () => {
    const proxy = await freezableProxy(new URL(testDb.connectionString));
    const url = new URL(testDb.connectionString);
    url.hostname = '127.0.0.1';
    url.port = String(proxy.port);
    const connection = createConnection(url.toString(), { max: 1 });
    try {
      await connection.pool.query('select 1');
      expect(connection.pool.totalCount).toBe(1);
      proxy.freeze();
      const started = Date.now();

      expect(await ping(connection.db, 300)).toBe('unavailable');

      expect(Date.now() - started).toBeLessThan(1500);
      await vi.waitFor(() => {
        expect(connection.pool.totalCount).toBe(0);
      });
    } finally {
      await proxy.close();
      await connection.close();
    }
  });
});
