import type { Database } from '@physalis/db';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface HeldLock {
  release: () => Promise<void>;
}

export async function holdLock(db: Database, lock: (tx: Transaction) => Promise<unknown>): Promise<HeldLock> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markLocked = () => {};
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve;
  });
  const holder = db.transaction(async (tx) => {
    await lock(tx);
    markLocked();
    await released;
  });
  await Promise.race([locked, holder]);
  return {
    release: async () => {
      release();
      await holder;
    },
  };
}
