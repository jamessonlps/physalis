import { IdempotencyKey } from '@physalis/contracts';
import { parseOrFail } from './errors.ts';

export function parseIdempotencyKey(value: unknown): string {
  return parseOrFail(IdempotencyKey, value, ['idempotencyKey']);
}
