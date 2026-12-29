import { validation } from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure } from './errors.ts';

export const CURSOR_VERSION = 1;

const Envelope = z.object({ v: z.number(), h: z.string(), k: z.unknown() });

function invalidCursor(code: 'invalid_cursor' | 'cursor_query_mismatch'): DomainFailure {
  return new DomainFailure(validation([{ path: ['cursor'], code }]));
}

export function encodeCursor(queryHash: string, key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify({ v: CURSOR_VERSION, h: queryHash, k: key }), 'utf8').toString('base64url');
}

export function decodeCursor<Key extends z.ZodType>(cursor: string, queryHash: string, keySchema: Key): z.output<Key> {
  const bytes = Buffer.from(cursor, 'base64url');
  if (bytes.toString('base64url') !== cursor) throw invalidCursor('invalid_cursor');
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw invalidCursor('invalid_cursor');
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success || envelope.data.v !== CURSOR_VERSION) throw invalidCursor('invalid_cursor');
  if (envelope.data.h !== queryHash) throw invalidCursor('cursor_query_mismatch');
  const key = keySchema.safeParse(envelope.data.k);
  if (!key.success) throw invalidCursor('invalid_cursor');
  return key.data;
}
