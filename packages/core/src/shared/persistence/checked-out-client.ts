import type { Pool, PoolClient } from 'pg';
import { toPersistenceError } from './transaction.ts';

export interface CheckedOutClient {
  readonly client: PoolClient;
  readonly lost: boolean;
  readonly lostCode: string | undefined;
  release: (discard?: boolean) => void;
}

export async function checkOutClient(pool: Pool): Promise<CheckedOutClient> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    throw toPersistenceError(error);
  }
  let lost = false;
  let lostCode: string | undefined;
  const onError = (error: Error): void => {
    lost = true;
    lostCode ??= toPersistenceError(error).code;
  };
  client.on('error', onError);
  return {
    client,
    get lost() {
      return lost;
    },
    get lostCode() {
      return lostCode;
    },
    release: (discard = false) => {
      client.off('error', onError);
      client.release(discard || lost);
    },
  };
}
