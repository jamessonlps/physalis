import { describe, expect, it } from 'vitest';
import { ProveError, waitUntil } from './wait.ts';

describe('waitUntil', () => {
  it('returns as soon as the check returns true, without waiting for the limit', async () => {
    let calls = 0;
    await waitUntil('the third call', () => {
      calls += 1;
      return calls === 3;
    }, { timeoutMs: 5000, intervalMs: 1 });
    expect(calls).toBe(3);
  });

  it('treats a check error as "not yet" and keeps trying', async () => {
    let calls = 0;
    await waitUntil('the service to come up', () => {
      calls += 1;
      if (calls < 3) throw new Error('connection refused');
      return true;
    }, { timeoutMs: 5000, intervalMs: 1 });
    expect(calls).toBe(3);
  });

  it('fails with ProveError saying what was missing and the last error when the limit passes', async () => {
    const waiting = waitUntil('Tempo to have the trace', () => {
      throw new Error('Tempo answered 500');
    }, { timeoutMs: 30, intervalMs: 5 });
    await expect(waiting).rejects.toBeInstanceOf(ProveError);
    await expect(waiting).rejects.toThrow('Missing, in 0.03 s: Tempo to have the trace (last error: Tempo answered 500)');
  });

  it('fails without a last error when the check only returns false', async () => {
    await expect(waitUntil('the list to become empty', () => false, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow(
      /^Missing, in 0.02 s: the list to become empty$/,
    );
  });
});
