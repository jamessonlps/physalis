import { describe, expect, it } from 'vitest';
import {
  blockedSeconds,
  registerFailure,
  THROTTLE_BLOCK_MS,
  THROTTLE_MAX_FAILURES,
  THROTTLE_WINDOW_MS,
  throttleKeyHash,
  type ThrottleState,
} from './throttle.ts';

const START = new Date('2026-11-12T12:00:00.000Z');
const at = (ms: number) => new Date(START.getTime() + ms);

function failTimes(times: number, state: ThrottleState | null = null, now = START) {
  const blocked: boolean[] = [];
  let current = state;
  for (let i = 0; i < times; i += 1) {
    const next = registerFailure(current, now);
    blocked.push(next.blocked);
    current = next.state;
  }
  return { state: current, blocked };
}

function memory() {
  const rows = new Map<string, ThrottleState>();
  const id = (scope: string, key: string) => `${scope}:${throttleKeyHash(key)}`;
  return {
    fail: (scope: string, key: string, now: Date) => {
      const next = registerFailure(rows.get(id(scope, key)) ?? null, now);
      rows.set(id(scope, key), next.state);
      return next.blocked;
    },
    blockedFor: (scope: string, key: string, now: Date) => blockedSeconds(rows.get(id(scope, key)) ?? null, now),
  };
}

describe('[core:attempt-limit-rule] the pure rule of the attempt limit', () => {
  it('[core:attempt-limit-rule] five failures block for 5 minutes, and the fifth is still an ordinary failure', () => {
    const { state, blocked } = failTimes(5);

    expect(THROTTLE_MAX_FAILURES).toBe(5);
    expect(blocked).toEqual([false, false, false, false, true]);
    expect(state?.failures).toBe(5);
    expect(state?.blockedUntil).toEqual(at(THROTTLE_BLOCK_MS));
    expect(blockedSeconds(state, START)).toBe(300);
    expect(blockedSeconds(failTimes(4).state, START)).toBeNull();
  });

  it('[core:attempt-limit-rule] the wait time goes down with the clock and rounds up', () => {
    const { state } = failTimes(5);

    expect(blockedSeconds(state, at(120_000))).toBe(180);
    expect(blockedSeconds(state, at(299_001))).toBe(1);
    expect(blockedSeconds(state, at(300_000))).toBeNull();
    expect(blockedSeconds(null, START)).toBeNull();
  });

  it('[core:attempt-limit-rule] a success resets: without state, the count restarts at 1', () => {
    expect(registerFailure(null, START)).toEqual({ state: { failures: 1, windowStart: START, blockedUntil: null }, blocked: false });
  });

  it('[core:attempt-limit-rule] after the 15-minute window without a block, the count restarts at 1', () => {
    const four = failTimes(4).state;

    const inside = registerFailure(four, at(THROTTLE_WINDOW_MS - 1));
    const after = registerFailure(four, at(THROTTLE_WINDOW_MS));

    expect(inside).toMatchObject({ state: { failures: 5, windowStart: START }, blocked: true });
    expect(after).toEqual({ state: { failures: 1, windowStart: at(THROTTLE_WINDOW_MS), blockedUntil: null }, blocked: false });
  });

  it('[core:attempt-limit-rule] after the block, the count restarts: another five failures are needed', () => {
    const blockedState = failTimes(5).state;
    const later = at(THROTTLE_BLOCK_MS);

    const again = failTimes(5, blockedState, later);

    expect(again.blocked).toEqual([false, false, false, false, true]);
    expect(again.state?.windowStart).toEqual(later);
    expect(registerFailure(blockedState, at(1000))).toMatchObject({ state: { failures: 6, blockedUntil: at(1000 + THROTTLE_BLOCK_MS) }, blocked: true });
  });

  it('[core:attempt-limit-rule] keys and scopes do not affect each other, and the key becomes sha256 in hexadecimal', () => {
    const store = memory();
    for (let i = 0; i < 5; i += 1) store.fail('login', 'dev@physalis.local', START);

    expect(store.blockedFor('login', 'dev@physalis.local', START)).toBe(300);
    expect(store.blockedFor('login', 'another@physalis.local', START)).toBeNull();
    expect(store.blockedFor('password_change', 'dev@physalis.local', START)).toBeNull();
    expect(throttleKeyHash('dev@physalis.local')).toMatch(/^[0-9a-f]{64}$/);
    expect(throttleKeyHash('dev@physalis.local')).not.toBe(throttleKeyHash('another@physalis.local'));
  });
});
