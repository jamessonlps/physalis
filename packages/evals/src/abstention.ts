import type { EvalAbstention } from '@physalis/contracts';

export interface AbstentionInput {
  readonly category: string;
  readonly expected: readonly string[];
  readonly returned: readonly string[];
}

export function abstained(result: Pick<AbstentionInput, 'returned'>): boolean {
  return result.returned.length === 0;
}

export function abstentionOf(results: readonly AbstentionInput[]): EvalAbstention {
  const falsePremise = results.filter((result) => result.category === 'false_premise');
  const correct = falsePremise.filter(abstained).length;
  const rate = falsePremise.length === 0 ? 1 : Math.round((correct / falsePremise.length) * 10_000) / 10_000;
  return { total: falsePremise.length, correct, rate };
}

export function wrongAbstentions(results: readonly AbstentionInput[]): number {
  return results.filter((result) => result.expected.length > 0 && abstained(result)).length;
}

export function leaks(results: readonly (AbstentionInput & { readonly id: string })[]): string[] {
  return results.filter((result) => result.category === 'false_premise' && !abstained(result)).map((result) => result.id);
}
