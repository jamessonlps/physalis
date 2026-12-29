export const FAIL_OPEN_REQUESTS = 200;
export const FAIL_OPEN_MEDIAN_LIMIT_MS = 200;
export const FAIL_OPEN_RSS_GROWTH_LIMIT_MB = 50;

export const MEMORY_RUNS = 3;
export const MEMORY_IDLE_RSS_LIMIT_MB = 175;
export const MEMORY_LOADED_RSS_LIMIT_MB = 190;

const MB = 1024 * 1024;

export function toMb(bytes: number): number {
  return bytes / MB;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) throw new Error('median of an empty list');
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
}

export interface FailOpenSample {
  readonly status: number;
  readonly ms: number;
}

export interface FailOpenVerdict {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly medianMs: number;
  readonly rssGrowthMb: number;
}

export function evaluateFailOpen(samples: readonly FailOpenSample[], rssBeforeBytes: number, rssAfterBytes: number): FailOpenVerdict {
  const problems: string[] = [];
  if (samples.length !== FAIL_OPEN_REQUESTS) {
    problems.push(`there were ${String(samples.length)} requests, ${String(FAIL_OPEN_REQUESTS)} were expected`);
  }
  const failed = samples.filter((sample) => sample.status < 200 || sample.status > 299);
  if (failed.length > 0) {
    problems.push(`${String(failed.length)} unsuccessful requests (status ${[...new Set(failed.map((sample) => sample.status))].join(', ')})`);
  }
  const medianMs = samples.length === 0 ? Number.POSITIVE_INFINITY : median(samples.map((sample) => sample.ms));
  if (!(medianMs < FAIL_OPEN_MEDIAN_LIMIT_MS)) {
    problems.push(`median of ${medianMs.toFixed(1)} ms, the limit is ${String(FAIL_OPEN_MEDIAN_LIMIT_MS)} ms`);
  }
  const rssGrowthMb = toMb(rssAfterBytes - rssBeforeBytes);
  if (rssGrowthMb > FAIL_OPEN_RSS_GROWTH_LIMIT_MB) {
    problems.push(`the RSS grew ${rssGrowthMb.toFixed(1)} MB, the limit is ${String(FAIL_OPEN_RSS_GROWTH_LIMIT_MB)} MB`);
  }
  return { ok: problems.length === 0, problems, medianMs, rssGrowthMb };
}

export function markdownTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [line(headers), line(headers.map(() => '---')), ...rows.map(line)].join('\n');
}

export interface MemoryReading {
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapTotal: number;
}

export interface MemoryRun {
  readonly idle: MemoryReading;
  readonly loaded: MemoryReading;
  readonly peakRss: number;
}

export interface MemoryVerdict {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly median: MemoryRun;
  readonly resultLine: string;
}

export function evaluateMemory(runs: readonly MemoryRun[]): MemoryVerdict {
  const of = (pick: (run: MemoryRun) => number): number => median(runs.map(pick));
  const middle: MemoryRun = {
    idle: {
      rss: of((run) => run.idle.rss),
      heapUsed: of((run) => run.idle.heapUsed),
      heapTotal: of((run) => run.idle.heapTotal),
    },
    loaded: {
      rss: of((run) => run.loaded.rss),
      heapUsed: of((run) => run.loaded.heapUsed),
      heapTotal: of((run) => run.loaded.heapTotal),
    },
    peakRss: of((run) => run.peakRss),
  };
  const problems: string[] = [];
  if (runs.length < MEMORY_RUNS) {
    problems.push(`there were ${String(runs.length)} boots, the minimum is ${String(MEMORY_RUNS)}`);
  }
  const idleMb = toMb(middle.idle.rss);
  const loadedMb = toMb(middle.loaded.rss);
  if (idleMb > MEMORY_IDLE_RSS_LIMIT_MB) {
    problems.push(`idle RSS of ${idleMb.toFixed(1)} MB (median), the limit is ${String(MEMORY_IDLE_RSS_LIMIT_MB)} MB`);
  }
  if (loadedMb > MEMORY_LOADED_RSS_LIMIT_MB) {
    problems.push(`RSS after the load of ${loadedMb.toFixed(1)} MB (median), the limit is ${String(MEMORY_LOADED_RSS_LIMIT_MB)} MB`);
  }
  const resultLine = `MEMORY_RESULT runs=${String(runs.length)} idle_rss_mb=${idleMb.toFixed(1)} loaded_rss_mb=${loadedMb.toFixed(1)} peak_rss_mb=${toMb(middle.peakRss).toFixed(1)}`;
  return { ok: problems.length === 0, problems, median: middle, resultLine };
}
