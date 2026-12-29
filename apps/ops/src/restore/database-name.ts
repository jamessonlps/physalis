import { assertRestoreDatabaseName, RESTORE_DATABASE_PREFIX } from '@physalis/core';
import { randomBytes } from 'node:crypto';

const SUFFIX_BYTES = 6;

export function newRestoreDatabaseName(mainDatabase: string, random: (size: number) => Buffer = randomBytes): string {
  return assertRestoreDatabaseName(`${RESTORE_DATABASE_PREFIX}${random(SUFFIX_BYTES).toString('hex')}`, mainDatabase);
}
