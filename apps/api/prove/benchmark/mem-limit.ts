export const LIMIT_MARGIN = 1.25;
export const LIMIT_STEP_MIB = 64;
export const SUM_CEILING_MIB = 4096;

export interface EvaluatedLimit {
  readonly service: string;
  readonly peakMib: number;
  readonly limitMib: number;
  readonly passes: boolean;
  readonly suggestedMib: number;
  readonly spareMib: number;
}

export function evaluateLimit(service: string, peakMib: number, limitMib: number): EvaluatedLimit {
  const withMargin = peakMib * LIMIT_MARGIN;
  const passes = withMargin <= limitMib;
  const above = Math.ceil(withMargin / LIMIT_STEP_MIB) * LIMIT_STEP_MIB;
  return { service, peakMib, limitMib, passes, suggestedMib: passes ? limitMib : Math.max(above, limitMib), spareMib: limitMib - withMargin };
}

export interface EvaluatedLimits {
  readonly services: readonly EvaluatedLimit[];
  readonly sumMib: number;
  readonly apply: boolean;
  readonly warnings: readonly string[];
}

export function evaluateLimits(entries: readonly { readonly service: string; readonly peakMib: number; readonly limitMib: number }[]): EvaluatedLimits {
  const services = entries.map((entry) => evaluateLimit(entry.service, entry.peakMib, entry.limitMib));
  const sumMib = services.filter((service) => service.service !== 'lgtm').reduce((sum, service) => sum + service.suggestedMib, 0);
  const warnings: string[] = [];
  if (sumMib > SUM_CEILING_MIB) warnings.push(`the sum of the ceilings without lgtm would be ${String(sumMib)} MiB, above ${String(SUM_CEILING_MIB)} MiB: do not apply, propose to the user`);
  return { services, sumMib, apply: sumMib <= SUM_CEILING_MIB, warnings };
}

export function limitLine(evaluated: EvaluatedLimit): string {
  return `MEM_LIMIT: ${evaluated.service} peak=${evaluated.peakMib.toFixed(0)} limit=${String(evaluated.limitMib)} -> ${String(evaluated.suggestedMib)}`;
}
