import { ConnectionId, SESSION_WRITE_OPERATIONS } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure, encodeCursor } from '../../../shared/domain/index.ts';
import { WorkPeriodCursorKey } from './cursor.ts';
import { normalizeWorkPeriodsInput, totalsByPeriod } from './work-period-page.ts';

const CONNECTION = ConnectionId.parse('019a0000-0000-7000-8000-000000001301');
const OTHER_CONNECTION = ConnectionId.parse('019a0000-0000-7000-8000-000000001302');
const KEY = WorkPeriodCursorKey.parse({ c: '2026-12-18T12:30:45.123456Z', id: '019a0000-0000-7000-8000-000000001401' });

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse the request');
}

describe('[core:work-periods-page] request for the periods of a connection', () => {
  it('[core:work-periods-page] with no cursor and no limit, it is the first page of 20; the limit goes from 1 to 100', () => {
    expect(normalizeWorkPeriodsInput(CONNECTION, {})).toMatchObject({ connectionId: CONNECTION, limit: 20, after: null });
    expect(normalizeWorkPeriodsInput(CONNECTION, { cursor: null, limit: 100 })).toMatchObject({ limit: 100, after: null });
    expect(failureOf(() => normalizeWorkPeriodsInput(CONNECTION, { limit: 101 }))).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_big' }] });
    expect(failureOf(() => normalizeWorkPeriodsInput(CONNECTION, { limit: 0 }))).toEqual({ kind: 'validation', issues: [{ path: ['limit'], code: 'too_small' }] });
  });

  it('[core:work-periods-page] the cursor is only valid for the periods of the same connection', () => {
    const cursor = encodeCursor(normalizeWorkPeriodsInput(CONNECTION, {}).queryHash, KEY);

    expect(normalizeWorkPeriodsInput(CONNECTION, { cursor }).after).toEqual(KEY);
    expect(failureOf(() => normalizeWorkPeriodsInput(OTHER_CONNECTION, { cursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
    expect(failureOf(() => normalizeWorkPeriodsInput(CONNECTION, { cursor: 'garbage' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'invalid_cursor' }],
    });
  });

  it('[core:work-periods-page] the totals of each period come in the order of the operations list, whatever order the counts arrive in', () => {
    const totals = totalsByPeriod([
      { sessionId: 'a', operation: 'add_comment', count: 1 },
      { sessionId: 'b', operation: 'update_task', count: 4 },
      { sessionId: 'a', operation: 'create_task', count: 3 },
      { sessionId: 'a', operation: 'move_doc', count: 2 },
    ]);

    expect(totals.get('a')).toEqual([
      { operation: 'create_task', count: 3 },
      { operation: 'add_comment', count: 1 },
      { operation: 'move_doc', count: 2 },
    ]);
    expect(totals.get('b')).toEqual([{ operation: 'update_task', count: 4 }]);
    expect(totals.get('c')).toBeUndefined();
    const everything = totalsByPeriod([...SESSION_WRITE_OPERATIONS].reverse().map((operation) => ({ sessionId: 'a', operation, count: 1 })));
    expect(everything.get('a')?.map((total) => total.operation)).toEqual([...SESSION_WRITE_OPERATIONS]);
  });
});
