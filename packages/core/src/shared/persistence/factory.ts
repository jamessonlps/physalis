import type { ChangeFeed, SystemCore } from '../domain/index.ts';
import { createChangeFeed } from './change-feed.ts';
import type { CoreDeps } from './core-deps.ts';
import { ping } from './ping.ts';

export function createSystemCore({ db, changeFeed }: Pick<CoreDeps, 'db'> & { readonly changeFeed: ChangeFeed | undefined }): SystemCore {
  return {
    ping: (timeoutMs) => ping(db, timeoutMs),
    changes: changeFeed ?? createChangeFeed(db.$client.options),
  };
}
