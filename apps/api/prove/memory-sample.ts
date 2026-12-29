export interface MemorySources {
  readonly memoryUsage: () => { readonly rss: number; readonly heapUsed: number; readonly heapTotal: number };
  readonly resourceUsage: () => { readonly maxRSS: number };
}

export interface MemorySampleBytes {
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapTotal: number;
  readonly peakRss: number;
}

export function readMemorySample(sources: MemorySources = process): MemorySampleBytes {
  const { rss, heapUsed, heapTotal } = sources.memoryUsage();
  return { rss, heapUsed, heapTotal, peakRss: sources.resourceUsage().maxRSS * 1024 };
}
