import type { Database } from '@physalis/db';
import { DatabaseError } from 'pg';
import { DomainFailure, StorageFailure } from '../domain/errors.ts';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export class PersistenceError extends Error {
  override readonly name = 'PersistenceError';
  readonly code: string | undefined;
  readonly constraint: string | undefined;

  constructor(code: string | undefined, constraint: string | undefined) {
    super(code === undefined ? 'persistence failure' : `database failure (SQLSTATE ${code})`);
    this.code = code;
    this.constraint = constraint;
  }
}

export function toPersistenceError(error: unknown): PersistenceError {
  let current: unknown = error;
  while (current instanceof Error) {
    if (current instanceof DatabaseError) return new PersistenceError(current.code, current.constraint);
    current = current.cause;
  }
  return new PersistenceError(undefined, undefined);
}

export async function inTransaction<T>(db: Database, work: (tx: Transaction) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(work);
  } catch (error) {
    if (error instanceof DomainFailure || error instanceof StorageFailure) throw error;
    throw toPersistenceError(error);
  }
}
