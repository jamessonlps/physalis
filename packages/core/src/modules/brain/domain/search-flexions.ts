export const MAX_QUERY_VARIANTS = 3;

export const FIXED_ENDING_WORDS: readonly string[] = ['não', 'então', 'são', 'vão', 'estão'];

interface Swap {
  readonly from: readonly string[];
  readonly to: string;
}

const SWAPS: readonly Swap[] = [
  { from: ['ão'], to: 'ões' },
  { from: ['ão'], to: 'ães' },
  { from: ['ão'], to: 'ãos' },
  { from: ['ões', 'ães', 'ãos'], to: 'ão' },
];

const WORD = /[\p{L}\p{N}]+/gu;

function withCase(replacement: string, original: string): string {
  const last = original.slice(-1);
  return last !== last.toLowerCase() ? replacement.toUpperCase() : replacement;
}

function swapWord(word: string, swap: Swap): string | null {
  const lower = word.toLowerCase();
  if (FIXED_ENDING_WORDS.includes(lower)) return null;
  for (const ending of swap.from) {
    if (lower.length > ending.length && lower.endsWith(ending)) {
      const stem = word.slice(0, word.length - ending.length);
      return stem + withCase(swap.to, word.slice(word.length - ending.length));
    }
  }
  return null;
}

export function queryVariants(query: string): string[] {
  const q = query.normalize('NFC');
  const variants: string[] = [];
  for (const swap of SWAPS) {
    const variant = q.replace(WORD, (word) => swapWord(word, swap) ?? word);
    if (variant !== q) variants.push(variant);
  }
  return variants.slice(0, MAX_QUERY_VARIANTS);
}
