import { describe, expect, it } from 'vitest';

import { restartNotice, type RestartReading } from './search-restart';

function notices(readings: RestartReading[], seenBefore = 0): number {
  let seen = seenBefore;
  let count = 0;
  for (const reading of readings) {
    const next = restartNotice(seen, reading);
    if (next.notify) count += 1;
    seen = next.seen;
  }
  return count;
}

describe('[web:search-web-restart-notice] the search’s restart warning', () => {
  it('[web:search-web-restart-notice] success(0), loading and success(1) warn once', () => {
    expect(
      notices([
        { status: 'success', restarted: 0 },
        { status: 'pending', restarted: 0 },
        { status: 'success', restarted: 1 },
      ]),
    ).toBe(1);
  });

  it('[web:search-web-restart-notice] success(1), error and success(1) do not warn again', () => {
    expect(
      notices([
        { status: 'success', restarted: 1 },
        { status: 'error', restarted: 0 },
        { status: 'success', restarted: 1 },
      ], 1),
    ).toBe(0);
  });

  it('[web:search-web-restart-notice] after a restart, loading and success(1) again do not repeat the warning', () => {
    expect(
      notices([
        { status: 'success', restarted: 0 },
        { status: 'success', restarted: 1 },
        { status: 'pending', restarted: 0 },
        { status: 'success', restarted: 1 },
      ]),
    ).toBe(1);
  });

  it('[web:search-web-restart-notice] a read with no data keeps the counter seen', () => {
    expect(restartNotice(2, { status: 'error', restarted: 0 })).toEqual({ notify: false, seen: 2 });
    expect(restartNotice(2, { status: 'pending', restarted: 0 })).toEqual({ notify: false, seen: 2 });
    expect(restartNotice(2, { status: 'success', restarted: 3 })).toEqual({ notify: true, seen: 3 });
  });
});
