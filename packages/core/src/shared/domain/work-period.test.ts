import { describe, expect, it } from 'vitest';
import { periodEndOnUndo, periodExpiresAt, periodLastWriteAt, periodStep, WORK_PERIOD_IDLE_MINUTES, workPeriodState } from './work-period.ts';

const START = new Date('2026-12-18T12:00:00.000Z');
const at = (ms: number) => new Date(START.getTime() + ms);
const SECOND = 1000;
const MINUTE = 60 * SECOND;

describe('[core:work-period-rules] the work periods of a connection', () => {
  it('[core:work-period-rules] the first write opens a period, which lasts 30 minutes after the last write', () => {
    expect(WORK_PERIOD_IDLE_MINUTES).toBe(30);
    expect(periodStep(null, START)).toEqual({ kind: 'open' });
    expect(periodExpiresAt(START)).toEqual(at(30 * MINUTE));
  });

  it('[core:work-period-rules] a write 29 minutes and 59 seconds after the last one continues the period', () => {
    const open = { expiresAt: periodExpiresAt(START) };
    expect(periodStep(open, at(29 * MINUTE + 59 * SECOND))).toEqual({ kind: 'continue' });
    expect(workPeriodState({ ...open, endedAt: null }, at(29 * MINUTE + 59 * SECOND))).toBe('open');
  });

  it('[core:work-period-rules] at exactly 30 minutes the open period closes at its expiry and another one opens', () => {
    const open = { expiresAt: periodExpiresAt(START) };
    expect(periodStep(open, at(30 * MINUTE))).toEqual({ kind: 'rotate', closeAt: at(30 * MINUTE) });
    expect(periodStep(open, at(5 * 60 * MINUTE))).toEqual({ kind: 'rotate', closeAt: at(30 * MINUTE) });
    expect(workPeriodState({ ...open, endedAt: null }, at(30 * MINUTE))).toBe('closed');
  });

  it('[core:work-period-rules] the ended_at of a closed period is the expiry; an ended period is closed even before it', () => {
    const closed = { startedAt: START, expiresAt: at(40 * MINUTE), endedAt: at(40 * MINUTE) };
    expect(workPeriodState(closed, at(10 * MINUTE))).toBe('closed');
    expect(periodLastWriteAt(closed)).toEqual(at(10 * MINUTE));
  });

  it('[core:work-period-rules] the last write is the expiry minus 30 minutes, never before the start nor after an earlier end', () => {
    expect(periodLastWriteAt({ startedAt: START, expiresAt: at(45 * MINUTE), endedAt: null })).toEqual(at(15 * MINUTE));
    expect(periodLastWriteAt({ startedAt: START, expiresAt: at(20 * MINUTE), endedAt: null })).toEqual(START);
    expect(periodLastWriteAt({ startedAt: START, expiresAt: at(45 * MINUTE), endedAt: at(5 * MINUTE) })).toEqual(at(5 * MINUTE));
  });

  it('[core:work-period-rules] undoing ends the period now, or at its expiry when it went idle earlier', () => {
    const period = { expiresAt: at(30 * MINUTE) };
    expect(periodEndOnUndo(period, at(10 * MINUTE))).toEqual(at(10 * MINUTE));
    expect(periodEndOnUndo(period, at(90 * MINUTE))).toEqual(at(30 * MINUTE));
  });
});
