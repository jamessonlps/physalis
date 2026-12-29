import type { DomainError } from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { backupRuns, backupSettings, type Database } from '@physalis/db';
import { asc } from 'drizzle-orm';

export async function resetBackup(db: Database): Promise<void> {
  await db.delete(backupRuns);
  await db.delete(backupSettings);
}

export async function backupSettingsRow(db: Database) {
  const rows = await db.select().from(backupSettings);
  return rows[0] ?? null;
}

export async function backupRunRows(db: Database) {
  return db.select().from(backupRuns).orderBy(asc(backupRuns.startedAt), asc(backupRuns.id));
}

export async function domainErrorOf(promise: Promise<unknown>): Promise<DomainError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have been rejected with a domain error');
}
