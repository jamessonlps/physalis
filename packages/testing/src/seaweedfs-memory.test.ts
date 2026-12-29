import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function readFromRepo(path: string): string {
  return readFileSync(join(import.meta.dirname, '../../..', path), 'utf8');
}

function serviceBlock(composePath: string, service: string): string {
  return new RegExp(`^  ${service}:\\n((?:    .*\\n|\\n)+)`, 'm').exec(readFromRepo(composePath))?.[1] ?? '';
}

function memLimitMib(block: string): number | undefined {
  const match = /^ {4}mem_limit: *"?(\d+)([mg])"?\s*$/m.exec(block);
  if (match?.[1] === undefined) return undefined;
  return Number(match[1]) * (match[2] === 'g' ? 1024 : 1);
}

function goMemLimitMib(block: string): number | undefined {
  const match = /^ {6}GOMEMLIMIT: *"?(\d+)MiB"?\s*$/m.exec(block);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

const COMPOSES = ['infra/compose.yml', 'infra/prod/compose.yml'] as const;

describe('seaweedfs memory in the composes', () => {
  it.each(COMPOSES)('[testing:seaweedfs-gomemlimit] %s: GOMEMLIMIT in MiB, above 50% and at most 80% of the seaweedfs mem_limit', (compose) => {
    const block = serviceBlock(compose, 'seaweedfs');
    const limit = memLimitMib(block);
    const goLimit = goMemLimitMib(block);
    expect(limit, `${compose}: seaweedfs mem_limit`).toBeDefined();
    expect(goLimit, `${compose}: seaweedfs GOMEMLIMIT in MiB`).toBeDefined();
    expect(goLimit ?? 0).toBeGreaterThan((limit ?? 0) * 0.5);
    expect(goLimit ?? Infinity).toBeLessThanOrEqual((limit ?? 0) * 0.8);
  });

  it('[testing:seaweedfs-gomemlimit] the seaweedfs mem_limit in the production environment is not below 448 MiB', () => {
    expect(memLimitMib(serviceBlock('infra/prod/compose.yml', 'seaweedfs')) ?? 0).toBeGreaterThanOrEqual(448);
  });

  it('[testing:seaweedfs-gomemlimit] the reader understands m and g and rejects a GOMEMLIMIT outside MiB', () => {
    expect(memLimitMib('    mem_limit: 448m\n')).toBe(448);
    expect(memLimitMib('    mem_limit: "2g"\n')).toBe(2048);
    expect(memLimitMib('    image: x\n')).toBeUndefined();
    expect(goMemLimitMib('      GOMEMLIMIT: 336MiB\n')).toBe(336);
    expect(goMemLimitMib('      GOMEMLIMIT: 336m\n')).toBeUndefined();
  });
});
