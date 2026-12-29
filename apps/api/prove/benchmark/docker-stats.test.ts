import { describe, expect, it } from 'vitest';
import { bytesFromText, parseStatsLine, parseCgroupMemory, parseStatsOutput, peakByService, serviceOfContainer } from './docker-stats.ts';

const PROJECT = 'physalis-prod-verify-bench-ab12';

describe('[bench:docker-stats] docker stats reading', () => {
  it('[bench:docker-stats] reads MemUsage in B, KiB, MiB and GiB (and the decimal kB, MB and GB)', () => {
    expect(bytesFromText('512B')).toBe(512);
    expect(bytesFromText('1.5KiB')).toBe(1536);
    expect(bytesFromText('66.48MiB')).toBeCloseTo(66.48 * 1024 * 1024, 3);
    expect(bytesFromText(' 2GiB ')).toBe(2 * 1024 ** 3);
    expect(bytesFromText('3kB')).toBe(3000);
    expect(bytesFromText('1.2MB')).toBe(1_200_000);
    expect(bytesFromText('1GB')).toBe(1e9);
    expect(bytesFromText('12 parsecs')).toBeUndefined();
    expect(bytesFromText('--')).toBeUndefined();
    expect(bytesFromText('1.2.3MiB')).toBeUndefined();
  });

  it('[bench:docker-stats] splits the service from the container name and ignores a container from another project', () => {
    expect(serviceOfContainer(`${PROJECT}-api-1`, PROJECT)).toBe('api');
    expect(serviceOfContainer(`${PROJECT}-seaweedfs-init-1`, PROJECT)).toBe('seaweedfs-init');
    expect(serviceOfContainer('other-api-1', PROJECT)).toBeUndefined();
    expect(serviceOfContainer(`${PROJECT}-`, PROJECT)).toBeUndefined();
  });

  it('[bench:docker-stats] finds the peak per service over a series of samples; a malformed line is ignored', () => {
    const output = [
      `${PROJECT}-api-1|120MiB / 384MiB`,
      `${PROJECT}-worker-1|90.5MiB / 256MiB`,
      'garbage without a slash',
      `${PROJECT}-api-1|no memory`,
      `${PROJECT}-api-1|1MiB / 2MiB / 3MiB`,
      `${PROJECT}-api-1|1MiB / 2MiB|extra`,
      `other-api-1|900MiB / 1GiB`,
      `${PROJECT}-api-1|0.2GiB / 384MiB`,
      `${PROJECT}-worker-1|80MiB / 256MiB`,
      '',
    ].join('\n');
    const samples = parseStatsOutput(output, PROJECT);
    expect(samples).toHaveLength(4);
    const peaks = peakByService(samples);
    expect(peaks.get('api')).toEqual({ peakBytes: 0.2 * 1024 ** 3, limitBytes: 384 * 1024 ** 2, samples: 2 });
    expect(peaks.get('worker')).toEqual({ peakBytes: 90.5 * 1024 ** 2, limitBytes: 256 * 1024 ** 2, samples: 2 });
    expect(parseStatsLine(`${PROJECT}-api-1|12MiB / x`, PROJECT)).toBeUndefined();
  });
});

describe('[bench:docker-stats] cgroup memory inside the container', () => {
  it('[bench:docker-stats] reads the memory.events counters, the ceiling, the peak and the swap; "max" means no ceiling and a malformed line is ignored', () => {
    const output = [
      'memory.events low 0 high 0 max 37 oom 0 oom_kill 0 oom_group_kill 0 ',
      'memory.max 335544320 ',
      'memory.peak 301989888 ',
      'memory.swap.current 4096 ',
      'memory.swap.max max ',
      'memory.swap.peak ',
      'junk 1 2 3',
      '',
    ].join('\n');
    expect(parseCgroupMemory(output)).toEqual({
      events: { low: 0, high: 0, max: 37, oom: 0, oom_kill: 0, oom_group_kill: 0 },
      max: 335_544_320,
      peak: 301_989_888,
      swapCurrent: 4096,
      swapMax: null,
      swapPeak: undefined,
    });
    expect(parseCgroupMemory('memory.events oom x max 2\nmemory.max 12 13\nmemory.peak abc')).toEqual({ events: { max: 2 }, max: undefined, peak: undefined, swapCurrent: undefined, swapMax: undefined, swapPeak: undefined });
  });
});
