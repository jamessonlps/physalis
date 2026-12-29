import { median } from '../stats.ts';

export const JUMP_ABOVE_IDLE_MB = 70;
export const JUMP_CEILING_MB = 250;

export function isJump(idleMb: number, afterLoadMb: number): boolean {
  return afterLoadMb - idleMb > JUMP_ABOVE_IDLE_MB || afterLoadMb > JUMP_CEILING_MB;
}

function sorted(numbers: readonly number[], what: string): number[] {
  if (numbers.length === 0) throw new Error(`${what} of an empty list`);
  return [...numbers].sort((a, b) => a - b);
}

export function percentile(numbers: readonly number[], p: number): number {
  const list = sorted(numbers, 'percentile');
  if (!(p > 0 && p <= 100)) throw new Error(`percentile outside (0, 100]: ${String(p)}`);
  return list[Math.ceil((p / 100) * list.length) - 1] ?? 0;
}

export interface Summary {
  readonly n: number;
  readonly median: number;
  readonly p90: number;
  readonly max: number;
}

export function summary(numbers: readonly number[]): Summary {
  const list = sorted(numbers, 'summary');
  return { n: list.length, median: median(list), p90: percentile(list, 90), max: list[list.length - 1] ?? 0 };
}

export type StatusClass = '2xx' | '409' | '4xx' | '5xx' | 'network';
export const STATUS_CLASSES: readonly StatusClass[] = ['2xx', '409', '4xx', '5xx', 'network'];

export function statusClassOf(status: number | null): StatusClass {
  if (status === null || status === 0) return 'network';
  if (status >= 200 && status < 300) return '2xx';
  if (status === 409) return '409';
  if (status >= 500) return '5xx';
  return '4xx';
}

export function isError(statusClass: StatusClass): boolean {
  return statusClass === '5xx' || statusClass === 'network';
}

export function countStatus(statuses: readonly (number | null)[]): Record<StatusClass, number> {
  const counts: Record<StatusClass, number> = { '2xx': 0, '409': 0, '4xx': 0, '5xx': 0, network: 0 };
  for (const status of statuses) counts[statusClassOf(status)] += 1;
  return counts;
}

export function throughput(requests: number, durationMs: number): number {
  if (!(durationMs > 0)) throw new Error('throughput with zero duration');
  return requests / (durationMs / 1000);
}

export interface Point {
  readonly t: number;
  readonly mb: number;
}

export const SOAK_MIN_POINTS = 10;
export const LEAK_MB_PER_HOUR = 2;

export function slopeMbPerHour(points: readonly Point[]): number {
  if (points.length < SOAK_MIN_POINTS) throw new Error(`slope with ${String(points.length)} points, the minimum is ${String(SOAK_MIN_POINTS)}`);
  const hours = points.map((point) => point.t / 3_600_000);
  const meanX = hours.reduce((sum, x) => sum + x, 0) / hours.length;
  const meanY = points.reduce((sum, point) => sum + point.mb, 0) / points.length;
  let numerator = 0;
  let denominator = 0;
  points.forEach((point, index) => {
    const dx = (hours[index] ?? 0) - meanX;
    numerator += dx * (point.mb - meanY);
    denominator += dx * dx;
  });
  if (denominator === 0) throw new Error('slope without time variation');
  return numerator / denominator;
}

export function noLeak(slope: number): boolean {
  return slope <= LEAK_MB_PER_HOUR;
}

export const LEAK_RSS_MB = 15;

export function rssGrowth(points: readonly Point[], warmUpMs: number, windowMs: number): number | undefined {
  const first = points[0];
  const last = points[points.length - 1];
  if (first === undefined || last === undefined) return undefined;
  const start = first.t + warmUpMs;
  const beginningEnd = start + windowMs;
  const endStart = last.t - windowMs;
  if (endStart < beginningEnd) return undefined;
  const beginning = points.filter((point) => point.t >= start && point.t <= beginningEnd).map((point) => point.mb);
  const end = points.filter((point) => point.t >= endStart).map((point) => point.mb);
  if (beginning.length === 0 || end.length === 0) return undefined;
  return median(end) - median(beginning);
}
