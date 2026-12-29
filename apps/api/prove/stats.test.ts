import { describe, expect, it } from 'vitest';
import {
  evaluateFailOpen,
  evaluateMemory,
  FAIL_OPEN_REQUESTS,
  markdownTable,
  median,
  MEMORY_IDLE_RSS_LIMIT_MB,
  MEMORY_LOADED_RSS_LIMIT_MB,
  MEMORY_RUNS,
  type FailOpenSample,
  type MemoryRun,
} from './stats.ts';

const MB = 1024 * 1024;
const fast = (count: number): FailOpenSample[] => Array.from({ length: count }, () => ({ status: 201, ms: 20 }));

describe('median', () => {
  it('returns the middle value of an odd-length list, regardless of order', () => {
    expect(median([30, 10, 20])).toBe(20);
  });

  it('returns the average of the two middle values in an even-length list', () => {
    expect(median([40, 10, 20, 30])).toBe(25);
  });

  it('rejects an empty list', () => {
    expect(() => median([])).toThrow('median of an empty list');
  });
});

describe('evaluateFailOpen', () => {
  it('approves 200 successful requests, a low median and a stable RSS', () => {
    const verdict = evaluateFailOpen(fast(FAIL_OPEN_REQUESTS), 300 * MB, 310 * MB);
    expect(verdict).toMatchObject({ ok: true, problems: [], medianMs: 20, rssGrowthMb: 10 });
  });

  it('fails when some request does not answer successfully', () => {
    const samples = [...fast(FAIL_OPEN_REQUESTS - 1), { status: 500, ms: 20 }];
    expect(evaluateFailOpen(samples, 0, 0).problems).toEqual(['1 unsuccessful requests (status 500)']);
  });

  it('fails when the median reaches 200 ms', () => {
    const slow = Array.from({ length: FAIL_OPEN_REQUESTS }, () => ({ status: 200, ms: 200 }));
    expect(evaluateFailOpen(slow, 0, 0).problems).toEqual(['median of 200.0 ms, the limit is 200 ms']);
  });

  it('accepts a few slow requests when the median stays below the limit', () => {
    const mixed = [...fast(FAIL_OPEN_REQUESTS - 10), ...Array.from({ length: 10 }, () => ({ status: 201, ms: 900 }))];
    expect(evaluateFailOpen(mixed, 0, 0).ok).toBe(true);
  });

  it('fails when the RSS grows more than 50 MB and accepts exactly 50 MB', () => {
    expect(evaluateFailOpen(fast(FAIL_OPEN_REQUESTS), 100 * MB, 151 * MB).problems).toEqual(['the RSS grew 51.0 MB, the limit is 50 MB']);
    expect(evaluateFailOpen(fast(FAIL_OPEN_REQUESTS), 100 * MB, 150 * MB).ok).toBe(true);
  });

  it('does not report growth when the RSS shrinks', () => {
    const verdict = evaluateFailOpen(fast(FAIL_OPEN_REQUESTS), 300 * MB, 280 * MB);
    expect(verdict.ok).toBe(true);
    expect(verdict.rssGrowthMb).toBe(-20);
  });

  it('fails a run with fewer than 200 requests, including none', () => {
    expect(evaluateFailOpen(fast(199), 0, 0).problems).toEqual(['there were 199 requests, 200 were expected']);
    const none = evaluateFailOpen([], 0, 0);
    expect(none.ok).toBe(false);
    expect(none.problems).toContain('there were 0 requests, 200 were expected');
  });
});

describe('markdownTable', () => {
  it('writes the header, the separator and one row per record', () => {
    expect(markdownTable(['A', 'B'], [['1', '2'], ['3', '4']])).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |');
  });
});

const memoryRun = (idleMb: number, loadedMb: number, peakMb = loadedMb): MemoryRun => ({
  idle: { rss: idleMb * MB, heapUsed: idleMb * MB * 0.2, heapTotal: idleMb * MB * 0.4 },
  loaded: { rss: loadedMb * MB, heapUsed: loadedMb * MB * 0.2, heapTotal: loadedMb * MB * 0.4 },
  peakRss: peakMb * MB,
});

describe('memory target limits', () => {
  it('are 175 MB idle, 190 MB after the load, on the median of 3 boots', () => {
    expect([MEMORY_IDLE_RSS_LIMIT_MB, MEMORY_LOADED_RSS_LIMIT_MB, MEMORY_RUNS]).toEqual([175, 190, 3]);
  });
});

describe('evaluateMemory', () => {
  it('approves the median within the target and writes the MEMORY_RESULT line with the peak', () => {
    const verdict = evaluateMemory([memoryRun(150, 160, 170), memoryRun(152, 162, 172), memoryRun(154, 164, 174)]);
    expect(verdict.ok).toBe(true);
    expect(verdict.problems).toEqual([]);
    expect(verdict.resultLine).toBe('MEMORY_RESULT runs=3 idle_rss_mb=152.0 loaded_rss_mb=162.0 peak_rss_mb=172.0');
  });

  it('uses the median of each measure: an outlier boot, upward, does not fail', () => {
    const verdict = evaluateMemory([memoryRun(150, 160), memoryRun(152, 162), memoryRun(300, 320)]);
    expect(verdict.ok).toBe(true);
    expect(verdict.median.idle.rss).toBe(152 * MB);
    expect(verdict.median.loaded.rss).toBe(162 * MB);
  });

  it('uses the median of each measure: one good boot, downward, does not hide two above the target', () => {
    const verdict = evaluateMemory([memoryRun(100, 110), memoryRun(180, 200), memoryRun(190, 210)]);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual([
      'idle RSS of 180.0 MB (median), the limit is 175 MB',
      'RSS after the load of 200.0 MB (median), the limit is 190 MB',
    ]);
  });

  it('accepts exactly 175 MB and 190 MB and fails slightly above, on each measure separately', () => {
    expect(evaluateMemory([memoryRun(175, 190), memoryRun(175, 190), memoryRun(175, 190)]).ok).toBe(true);
    expect(evaluateMemory([memoryRun(176, 190), memoryRun(176, 190), memoryRun(176, 190)]).problems).toEqual([
      'idle RSS of 176.0 MB (median), the limit is 175 MB',
    ]);
    expect(evaluateMemory([memoryRun(175, 191), memoryRun(175, 191), memoryRun(175, 191)]).problems).toEqual([
      'RSS after the load of 191.0 MB (median), the limit is 190 MB',
    ]);
  });

  it('the peak RSS appears on the line, but does not fail by itself', () => {
    const verdict = evaluateMemory([memoryRun(150, 160, 400), memoryRun(150, 160, 400), memoryRun(150, 160, 400)]);
    expect(verdict.ok).toBe(true);
    expect(verdict.resultLine).toContain('peak_rss_mb=400.0');
  });

  it('does not count with fewer than 3 boots, even within the target', () => {
    const verdict = evaluateMemory([memoryRun(150, 160), memoryRun(150, 160)]);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual(['there were 2 boots, the minimum is 3']);
    expect(verdict.resultLine).toContain('runs=2 ');
  });

  it('computes the median of the used heap and the total heap of each moment', () => {
    const verdict = evaluateMemory([memoryRun(100, 110), memoryRun(150, 160), memoryRun(200, 210)]);
    expect(verdict.median.idle).toEqual({ rss: 150 * MB, heapUsed: 30 * MB, heapTotal: 60 * MB });
    expect(verdict.median.loaded).toEqual({ rss: 160 * MB, heapUsed: 32 * MB, heapTotal: 64 * MB });
  });
});
