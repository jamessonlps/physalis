import { describe, expect, it } from 'vitest';
import { statusClassOf, countStatus, rssGrowth, isError, isJump, slopeMbPerHour, percentile, summary, noLeak, throughput } from './statistics.ts';

describe('[bench:jump-and-stats] jump and per-arm summary', () => {
  it('[bench:jump-and-stats] a jump is after the load more than 70 MB above idle or above 250 MB', () => {
    expect(isJump(170, 240)).toBe(false);
    expect(isJump(170, 240.1)).toBe(true);
    expect(isJump(200, 250)).toBe(false);
    expect(isJump(200, 250.1)).toBe(true);
    expect(isJump(170, 210)).toBe(false);
  });

  it('[bench:jump-and-stats] median, p90 (nearest rank) and max per arm; an empty list is rejected', () => {
    expect(summary([5, 1, 4, 2, 3])).toEqual({ n: 5, median: 3, p90: 5, max: 5 });
    expect(summary([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])).toEqual({ n: 10, median: 55, p90: 90, max: 100 });
    expect(summary([7])).toEqual({ n: 1, median: 7, p90: 7, max: 7 });
    expect(() => summary([])).toThrow('empty list');
  });
});

describe('[bench:percentiles-and-throughput] percentiles, throughput and status', () => {
  it('[bench:percentiles-and-throughput] p50, p95 and p99 by nearest rank', () => {
    const numbers = Array.from({ length: 100 }, (_unused, index) => 100 - index);
    expect(percentile(numbers, 50)).toBe(50);
    expect(percentile(numbers, 95)).toBe(95);
    expect(percentile(numbers, 99)).toBe(99);
    expect(percentile([1, 2, 3], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
    expect(percentile([1, 2, 3, 4], 99)).toBe(4);
    expect(() => percentile([], 50)).toThrow('empty list');
    expect(() => percentile([1], 0)).toThrow('outside');
  });

  it('[bench:percentiles-and-throughput] throughput in requests per second', () => {
    expect(throughput(300, 60_000)).toBe(5);
    expect(() => throughput(1, 0)).toThrow('zero duration');
  });

  it('[bench:percentiles-and-throughput] count by status (2xx, 409, other 4xx, 5xx, network) and an error only on 5xx and network', () => {
    expect(countStatus([200, 201, 204, 409, 404, 422, 500, 503, null, 0])).toEqual({ '2xx': 3, '409': 1, '4xx': 2, '5xx': 2, network: 2 });
    expect(statusClassOf(302)).toBe('4xx');
    expect([isError('2xx'), isError('409'), isError('4xx'), isError('5xx'), isError('network')]).toEqual([false, false, false, true, true]);
  });
});

describe('[bench:soak-slope] heap slope in the soak', () => {
  const points = (mbPerHour: number, count = 60): { t: number; mb: number }[] =>
    Array.from({ length: count }, (_unused, index) => ({ t: index * 30_000, mb: 40 + (mbPerHour * index * 30_000) / 3_600_000 + (index % 2 === 0 ? 0.3 : -0.3) }));

  it('[bench:soak-slope] slope in MB per hour by least squares', () => {
    expect(slopeMbPerHour(points(10))).toBeCloseTo(10, 0);
    expect(slopeMbPerHour(points(0))).toBeCloseTo(0, 0);
    expect(slopeMbPerHour(Array.from({ length: 10 }, (_unused, index) => ({ t: index * 360_000, mb: index })))).toBeCloseTo(10, 6);
  });

  it('[bench:soak-slope] up to 2 MB per hour is no leak; above, a leak', () => {
    expect(noLeak(slopeMbPerHour(points(1.5)))).toBe(true);
    expect(noLeak(2)).toBe(true);
    expect(noLeak(slopeMbPerHour(points(3)))).toBe(false);
  });

  it('[bench:soak-slope] fewer than 10 points is rejected, and so are points at the same instant', () => {
    expect(() => slopeMbPerHour(points(1, 9))).toThrow('the minimum is 10');
    expect(() => slopeMbPerHour(Array.from({ length: 10 }, () => ({ t: 5, mb: 1 })))).toThrow('without time variation');
  });

  it('[bench:soak-slope] RSS growth: median of the last 10 minutes minus that of the 10 after warmup', () => {
    const rss = Array.from({ length: 61 }, (_unused, index) => ({ t: index * 30_000, mb: index < 30 ? 100 : 120 }));
    expect(rssGrowth(rss, 5 * 60_000, 10 * 60_000)).toBe(20);
    expect(rssGrowth(rss.slice(0, 30), 5 * 60_000, 10 * 60_000)).toBeUndefined();
    expect(rssGrowth([], 0, 1)).toBeUndefined();
  });
});
