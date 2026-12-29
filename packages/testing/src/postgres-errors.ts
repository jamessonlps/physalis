import { DatabaseError } from 'pg';
import { expect } from 'vitest';

export const PG_ERROR = {
  restrictViolation: '23001',
  invalidTextRepresentation: '22P02',
  notNullViolation: '23502',
  foreignKeyViolation: '23503',
  uniqueViolation: '23505',
  checkViolation: '23514',
} as const;

const MAX_CAUSE_DEPTH = 5;

export function findPostgresError(error: unknown): DatabaseError | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth += 1) {
    if (current instanceof DatabaseError) return current;
    current = current.cause;
  }
  return undefined;
}

export async function catchPostgresError(operation: PromiseLike<unknown>): Promise<DatabaseError> {
  try {
    await operation;
  } catch (error) {
    const found = findPostgresError(error);
    if (found) return found;
    throw error;
  }
  throw new Error('The operation should have been refused by Postgres, but it went through.');
}

export async function expectPostgresRefusal(
  operation: PromiseLike<unknown>,
  expected: { code: string; constraint?: string },
): Promise<DatabaseError> {
  const error = await catchPostgresError(operation);
  expect(error.code, error.message).toBe(expected.code);
  if (expected.constraint !== undefined) expect(error.constraint).toBe(expected.constraint);
  return error;
}
