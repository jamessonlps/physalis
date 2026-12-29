const UNITS: Readonly<Record<string, number>> = {
  B: 1,
  kB: 1000,
  KB: 1000,
  KiB: 1024,
  MB: 1000 ** 2,
  MiB: 1024 ** 2,
  GB: 1000 ** 3,
  GiB: 1024 ** 3,
};

export function bytesFromText(text: string): number | undefined {
  const found = /^([\d.]+)\s*([A-Za-z]+)$/.exec(text.trim());
  if (found === null) return undefined;
  const factor = UNITS[found[2] ?? ''];
  const value = Number(found[1]);
  if (factor === undefined || !Number.isFinite(value)) return undefined;
  return value * factor;
}

export interface ContainerSample {
  readonly service: string;
  readonly usedBytes: number;
  readonly limitBytes: number;
}

export function serviceOfContainer(name: string, project: string): string | undefined {
  if (!name.startsWith(`${project}-`)) return undefined;
  const service = name.slice(project.length + 1).replace(/-\d+$/, '');
  return service === '' ? undefined : service;
}

export function parseStatsLine(line: string, project: string): ContainerSample | undefined {
  const [name = '', memory, ...remainder] = line.trim().split('|');
  if (memory === undefined || remainder.length > 0) return undefined;
  const service = serviceOfContainer(name, project);
  const parts = memory.split('/');
  if (service === undefined || parts.length !== 2) return undefined;
  const usedBytes = bytesFromText(parts[0] ?? '');
  const limitBytes = bytesFromText(parts[1] ?? '');
  if (usedBytes === undefined || limitBytes === undefined) return undefined;
  return { service, usedBytes, limitBytes };
}

export function parseStatsOutput(output: string, project: string): ContainerSample[] {
  return output.split('\n').flatMap((line) => {
    const sample = parseStatsLine(line, project);
    return sample === undefined ? [] : [sample];
  });
}

export interface ServicePeak {
  readonly peakBytes: number;
  readonly limitBytes: number;
  readonly samples: number;
}

export function peakByService(samples: readonly ContainerSample[]): Map<string, ServicePeak> {
  const peaks = new Map<string, ServicePeak>();
  for (const sample of samples) {
    const previous = peaks.get(sample.service);
    peaks.set(sample.service, {
      peakBytes: Math.max(previous?.peakBytes ?? 0, sample.usedBytes),
      limitBytes: sample.limitBytes,
      samples: (previous?.samples ?? 0) + 1,
    });
  }
  return peaks;
}

export const CGROUP_FILES = ['memory.events', 'memory.max', 'memory.peak', 'memory.swap.current', 'memory.swap.max', 'memory.swap.peak'] as const;

export const CGROUP_COMMAND = `for f in ${CGROUP_FILES.join(' ')}; do printf '%s ' "$f"; tr '\\n' ' ' < /sys/fs/cgroup/$f 2>/dev/null; echo; done`;

const KNOWN_CGROUP_FILES = new Set<string>(CGROUP_FILES);

export interface CgroupMemory {
  readonly events: Readonly<Record<string, number>>;
  readonly max: number | null | undefined;
  readonly peak: number | null | undefined;
  readonly swapCurrent: number | null | undefined;
  readonly swapMax: number | null | undefined;
  readonly swapPeak: number | null | undefined;
}

function cgroupValue(text: string | undefined): number | null | undefined {
  if (text === undefined || text === '') return undefined;
  if (text === 'max') return null;
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

export function parseCgroupMemory(output: string): CgroupMemory {
  const content = new Map<string, string[]>();
  for (const line of output.split('\n')) {
    const [file = '', ...remainder] = line.trim().split(/\s+/);
    if (KNOWN_CGROUP_FILES.has(file)) content.set(file, remainder.filter((part) => part !== ''));
  }
  const events: Record<string, number> = {};
  const pairs = content.get('memory.events') ?? [];
  for (let index = 0; index + 1 < pairs.length; index += 2) {
    const name = pairs[index] ?? '';
    const value = pairs[index + 1] ?? '';
    if (/^[a-z_]+$/.test(name) && /^\d+$/.test(value)) events[name] = Number(value);
  }
  const single = (file: string): number | null | undefined => {
    const parts = content.get(file);
    return parts?.length === 1 ? cgroupValue(parts[0]) : undefined;
  };
  return { events, max: single('memory.max'), peak: single('memory.peak'), swapCurrent: single('memory.swap.current'), swapMax: single('memory.swap.max'), swapPeak: single('memory.swap.peak') };
}
