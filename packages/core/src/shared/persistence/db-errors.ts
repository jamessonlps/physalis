import { DatabaseError } from 'pg';

export const TAG_NAME_UNIQUE_INDEX = 'tags_name_unique_idx';

export function isNameTakenViolation(error: unknown, index: string = TAG_NAME_UNIQUE_INDEX): boolean {
  let current: unknown = error;
  while (current instanceof Error) {
    if (current instanceof DatabaseError) return current.code === '23505' && current.constraint === index;
    current = current.cause;
  }
  return false;
}
