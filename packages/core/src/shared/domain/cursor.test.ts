import { describe, expect, it } from 'vitest';
import { CURSOR_VERSION, decodeCursor, encodeCursor } from './cursor.ts';
import { SearchCursorKey } from '../../modules/brain/index.ts';
import { ActivityCursorKey, ListCursorKey } from '../../modules/tasks/index.ts';
import { DomainFailure } from './errors.ts';

const HASH = 'a'.repeat(64);
const UUID = '019a0000-0000-7000-8000-000000001201';
const STATUS_UUID = '019a0000-0000-7000-8000-000000001101';

const MANUAL_KEY = { s: 'manual', g: 1, sp: 'a1', si: STATUS_UUID, tp: 'a0V', id: UUID } as const;
const DUE_KEY = { s: 'due', g: 0, sp: 'a0', si: STATUS_UUID, dn: 1, dv: '0001-01-01', tp: 'a2', id: UUID } as const;
const PRIORITY_KEY = { s: 'priority', g: 2, sp: 'a2', si: STATUS_UUID, pr: 3, tp: 'a0', id: UUID } as const;
const ACTIVITY_KEY = { c: '2026-11-07T12:30:45.123456Z', id: UUID } as const;
const SEARCH_KEY = { x: false, r: '0.0607927', id: UUID } as const;

function handmade(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the cursor');
}

const invalid = { kind: 'validation', issues: [{ path: ['cursor'], code: 'invalid_cursor' }] };
const otherQuery = { kind: 'validation', issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }] };

describe('[core:cursor] opaque cursor', () => {
  it('[core:cursor] encodes and decodes the key of each list ordering, without losing a field', () => {
    for (const key of [MANUAL_KEY, DUE_KEY, PRIORITY_KEY]) {
      const cursor = encodeCursor(HASH, ListCursorKey.parse(key));
      expect(decodeCursor(cursor, HASH, ListCursorKey)).toEqual(key);
    }
  });

  it('[core:cursor] encodes and decodes the history key with the instant in microseconds', () => {
    const cursor = encodeCursor(HASH, ActivityCursorKey.parse(ACTIVITY_KEY));
    expect(decodeCursor(cursor, HASH, ActivityCursorKey)).toEqual(ACTIVITY_KEY);
  });

  it('[core:cursor] encodes and decodes the search key: exact ref, rank as text and id', () => {
    for (const key of [SEARCH_KEY, { x: true, r: '0', id: UUID }, { x: false, r: '1e-05', id: UUID }, { x: false, r: '0.3', id: UUID }]) {
      expect(decodeCursor(encodeCursor(HASH, SearchCursorKey.parse(key)), HASH, SearchCursorKey)).toEqual(key);
    }
  });

  it('[core:cursor] the search key rejects a rank that is not a number in text, an extra field and an id outside the format', () => {
    for (const key of [
      { ...SEARCH_KEY, r: 'NaN' },
      { ...SEARCH_KEY, r: '-1' },
      { ...SEARCH_KEY, r: '0.1; drop table' },
      { ...SEARCH_KEY, r: 0.5 },
      { ...SEARCH_KEY, x: 'sim' },
      { ...SEARCH_KEY, id: 'not-a-uuid' },
      { ...SEARCH_KEY, extra: 1 },
    ]) {
      expect(failureOf(() => decodeCursor(handmade({ v: CURSOR_VERSION, h: HASH, k: key }), HASH, SearchCursorKey))).toEqual(invalid);
    }
  });

  it('[core:cursor] is base64url of a JSON with the version, the query hash and the key', () => {
    const cursor = encodeCursor(HASH, ListCursorKey.parse(MANUAL_KEY));
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))).toEqual({ v: CURSOR_VERSION, h: HASH, k: MANUAL_KEY });
  });

  it('[core:cursor] cursor from another query is rejected as cursor_query_mismatch', () => {
    const cursor = encodeCursor(HASH, ListCursorKey.parse(MANUAL_KEY));
    expect(failureOf(() => decodeCursor(cursor, 'b'.repeat(64), ListCursorKey))).toEqual(otherQuery);
  });

  it('[core:cursor] cursor from another version is rejected, even with the right hash and key', () => {
    const cursor = handmade({ v: CURSOR_VERSION + 1, h: HASH, k: MANUAL_KEY });
    expect(failureOf(() => decodeCursor(cursor, HASH, ListCursorKey))).toEqual(invalid);
  });

  it('[core:cursor] tampered cursor is rejected: loose text, base64 outside the pattern, broken JSON or outside the format', () => {
    const valid = encodeCursor(HASH, ListCursorKey.parse(MANUAL_KEY));
    const tampered = [
      'this is not a cursor',
      `${valid}=`,
      valid.slice(0, -3),
      Buffer.from('{"v":1,', 'utf8').toString('base64url'),
      handmade('text'),
      handmade({ v: CURSOR_VERSION, h: 7, k: MANUAL_KEY }),
      handmade({ v: CURSOR_VERSION, k: MANUAL_KEY }),
    ];
    for (const cursor of tampered) {
      expect(failureOf(() => decodeCursor(cursor, HASH, ListCursorKey)), cursor).toEqual(invalid);
    }
  });

  it('[core:cursor] key outside the schema is rejected: extra field, wrong type, id that is not UUID, NUL or impossible date', () => {
    const wrongKeys: unknown[] = [
      { ...MANUAL_KEY, extra: 1 },
      { ...MANUAL_KEY, g: 3 },
      { ...MANUAL_KEY, id: 'not-a-uuid' },
      { ...MANUAL_KEY, tp: '' },
      { ...MANUAL_KEY, tp: 'a\u0000b' },
      { ...MANUAL_KEY, sp: 'a\u0000b' },
      { ...DUE_KEY, dv: '2026-13-45' },
      { ...DUE_KEY, dn: 2 },
      { ...PRIORITY_KEY, pr: 4 },
      { s: 'manual' },
      { ...MANUAL_KEY, s: 'another' },
      null,
    ];
    for (const key of wrongKeys) {
      const cursor = handmade({ v: CURSOR_VERSION, h: HASH, k: key });
      expect(failureOf(() => decodeCursor(cursor, HASH, ListCursorKey)), JSON.stringify(key)).toEqual(invalid);
    }
  });

  it('[core:cursor] the history key requires the instant with six digits and a possible date', () => {
    const wrongKeys: unknown[] = [
      { ...ACTIVITY_KEY, c: '2026-11-07T12:30:45.123Z' },
      { ...ACTIVITY_KEY, c: '2026-11-07T12:30:45.123456+03:00' },
      { ...ACTIVITY_KEY, c: '2026-02-30T12:30:45.123456Z' },
      { ...ACTIVITY_KEY, c: '0000-01-01T00:00:00.000000Z' },
      { ...ACTIVITY_KEY, id: 'x' },
      { c: ACTIVITY_KEY.c },
    ];
    for (const key of wrongKeys) {
      const cursor = handmade({ v: CURSOR_VERSION, h: HASH, k: key });
      expect(failureOf(() => decodeCursor(cursor, HASH, ActivityCursorKey)), JSON.stringify(key)).toEqual(invalid);
    }
  });

  it('[core:cursor] a list cursor is not valid for history and vice versa, even with the same hash', () => {
    const listCursor = encodeCursor(HASH, ListCursorKey.parse(MANUAL_KEY));
    const activityCursor = encodeCursor(HASH, ActivityCursorKey.parse(ACTIVITY_KEY));
    expect(failureOf(() => decodeCursor(listCursor, HASH, ActivityCursorKey))).toEqual(invalid);
    expect(failureOf(() => decodeCursor(activityCursor, HASH, ListCursorKey))).toEqual(invalid);
  });

  it('[core:cursor] the error does not repeat the received value', () => {
    const error = failureOf(() => decodeCursor('secret-of-the-user', HASH, ListCursorKey));
    expect(JSON.stringify(error)).not.toContain('secret');
  });
});
