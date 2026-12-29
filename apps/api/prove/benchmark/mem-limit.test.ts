import { describe, expect, it } from 'vitest';
import { evaluateLimit, evaluateLimits, limitLine } from './mem-limit.ts';

describe('[bench:mem-limit-margin] mem_limit margin', () => {
  it('[bench:mem-limit-margin] peak x 1.25 <= limit passes and keeps the limit, with the spare', () => {
    expect(evaluateLimit('api', 200, 256)).toEqual({ service: 'api', peakMib: 200, limitMib: 256, passes: true, suggestedMib: 256, spareMib: 6 });
    expect(evaluateLimit('web', 76.8, 96).passes).toBe(true);
  });

  it('[bench:mem-limit-margin] otherwise suggests the multiple of 64 MiB above peak x 1.25', () => {
    expect(evaluateLimit('worker', 220, 256)).toMatchObject({ passes: false, suggestedMib: 320 });
    expect(evaluateLimit('collab', 256, 256)).toMatchObject({ passes: false, suggestedMib: 320 });
    expect(evaluateLimit('x', 204.8, 192)).toMatchObject({ passes: false, suggestedMib: 256 });
  });

  it('[bench:mem-limit-margin] never suggests reducing: a small peak keeps the large limit', () => {
    expect(evaluateLimit('postgres', 50, 768)).toMatchObject({ passes: true, suggestedMib: 768 });
    expect(limitLine(evaluateLimit('postgres', 50.4, 768))).toBe('MEM_LIMIT: postgres peak=50 limit=768 -> 768');
  });

  it('[bench:mem-limit-margin] a sum above 4 GiB (without lgtm) warns and does not apply', () => {
    const inside = evaluateLimits([
      { service: 'api', peakMib: 300, limitMib: 384 },
      { service: 'lgtm', peakMib: 1500, limitMib: 2048 },
    ]);
    expect(inside).toMatchObject({ sumMib: 384, apply: true, warnings: [] });
    const foreign = evaluateLimits([
      { service: 'postgres', peakMib: 2000, limitMib: 768 },
      { service: 'backup', peakMib: 1000, limitMib: 768 },
    ]);
    expect(foreign.sumMib).toBe(2560 + 1280);
    const overLimit = evaluateLimits([...foreign.services.map((item) => ({ service: item.service, peakMib: item.peakMib, limitMib: item.limitMib })), { service: 'worker', peakMib: 300, limitMib: 256 }]);
    expect(overLimit.apply).toBe(false);
    expect(overLimit.warnings[0]).toContain('above 4096 MiB');
  });
});
