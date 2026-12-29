import { createObjectStorage, type StorageConfig } from '@physalis/core';
import { extractWorkspace } from '@physalis/core/testing';
import type { Database } from '@physalis/db';

const QUIET_LOG = { info: () => undefined, warn: () => undefined, error: () => undefined };

export async function runFileExtraction(db: Database, storage: StorageConfig, workspaceId: string): Promise<readonly string[]> {
  const objectStorage = createObjectStorage(storage);
  const outcomes: string[] = [];
  for (let round = 0; round < 50; round += 1) {
    const result = await extractWorkspace(db, objectStorage, workspaceId, { log: QUIET_LOG });
    outcomes.push(...result.outcomes);
    if (result.late === 0 || !result.outcomes.includes('published')) break;
  }
  return outcomes;
}
