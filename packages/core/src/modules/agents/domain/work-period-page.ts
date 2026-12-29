import { ConnectionId, ListWorkPeriodsInput, SESSION_WRITE_OPERATIONS, type SessionWriteOperation, type SessionWriteTotal } from '@physalis/contracts';
import { decodeCursor, parseOrFail, requestHash } from '../../../shared/domain/index.ts';
import { WorkPeriodCursorKey } from './cursor.ts';

export const LIST_WORK_PERIODS_OPERATION = 'list_work_periods';

export interface NormalizedWorkPeriods {
  readonly connectionId: ConnectionId;
  readonly limit: number;
  readonly after: WorkPeriodCursorKey | null;
  readonly queryHash: string;
}

export function normalizeWorkPeriodsInput(connectionId: ConnectionId, value: unknown): NormalizedWorkPeriods {
  const parsed = parseOrFail(ListWorkPeriodsInput, value);
  const queryHash = requestHash(LIST_WORK_PERIODS_OPERATION, { connectionId });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, WorkPeriodCursorKey);
  return { connectionId, limit: parsed.limit, after, queryHash };
}

export interface PeriodOperationCount {
  readonly sessionId: string;
  readonly operation: SessionWriteOperation;
  readonly count: number;
}

export function totalsByPeriod(counts: readonly PeriodOperationCount[]): ReadonlyMap<string, SessionWriteTotal[]> {
  const byPeriod = new Map<string, SessionWriteTotal[]>();
  for (const { sessionId, operation, count } of counts) byPeriod.set(sessionId, [...(byPeriod.get(sessionId) ?? []), { operation, count }]);
  for (const totals of byPeriod.values()) totals.sort((a, b) => SESSION_WRITE_OPERATIONS.indexOf(a.operation) - SESSION_WRITE_OPERATIONS.indexOf(b.operation));
  return byPeriod;
}
