import type { Database } from '@physalis/db';
import type { Pool } from 'pg';
import type { PingResult } from '../domain/ping.ts';
import { checkOutClient, type CheckedOutClient } from './checked-out-client.ts';

const probes = new WeakMap<Pool, Promise<PingResult>>();

async function probe(pool: Pool, timeoutMs: number): Promise<PingResult> {
  let checkedOut: CheckedOutClient;
  try {
    checkedOut = await checkOutClient(pool);
  } catch {
    return 'unavailable';
  }
  const config = { text: 'select 1', query_timeout: timeoutMs };
  try {
    await checkedOut.client.query(config);
  } catch {
    checkedOut.release(true);
    return 'unavailable';
  }
  checkedOut.release();
  return 'ok';
}

export async function ping(db: Database, timeoutMs: number): Promise<PingResult> {
  const pool = db.$client;
  let shared = probes.get(pool);
  if (shared === undefined) {
    shared = probe(pool, timeoutMs).finally(() => {
      probes.delete(pool);
    });
    probes.set(pool, shared);
  }
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<PingResult>((resolve) => {
    timer = setTimeout(() => {
      resolve('unavailable');
    }, timeoutMs);
  });
  try {
    return await Promise.race([shared, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
