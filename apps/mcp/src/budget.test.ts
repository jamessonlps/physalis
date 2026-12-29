import { describe, expect, it } from 'vitest';
import { estimateTokens, largestFitting, responseTokens } from './budget.ts';

describe('token estimation', () => {
  it('counts one token per 4 characters, rounding up', () => {
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(4)).toBe(1);
    expect(estimateTokens(5)).toBe(2);
  });

  it('the response counts the JSON of the structured part once (the text is the same JSON)', () => {
    const structured = { a: 'xxxx' };
    expect(responseTokens(structured)).toBe(estimateTokens(JSON.stringify(structured).length));
    expect(responseTokens({ a: 'xxxx', b: 'y'.repeat(8) })).toBeGreaterThan(responseTokens(structured));
  });
});

describe('largestFitting', () => {
  const fitsUpTo = (limit: number) => (n: number) => n <= limit;

  it('returns the maximum when everything fits', () => {
    expect(largestFitting(1, 10, fitsUpTo(10))).toBe(10);
  });

  it('finds the largest that fits in the middle of the range', () => {
    for (const limit of [1, 2, 3, 6, 9]) expect(largestFitting(1, 10, fitsUpTo(limit))).toBe(limit);
  });

  it('returns the minimum when not even it fits, so the response always advances', () => {
    expect(largestFitting(1, 10, fitsUpTo(0))).toBe(1);
  });

  it('an empty range returns the minimum without testing anything', () => {
    let calls = 0;
    expect(
      largestFitting(0, 0, () => {
        calls += 1;
        return true;
      }),
    ).toBe(0);
    expect(calls).toBe(0);
  });
});

describe('[mcp:budget-counts-json-once] the size limit measures the JSON once', () => {
  const tag = (n: number) => ({ id: `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`, name: `Tag ${String(n)}`, color: 'gray' });
  const page = (count: number) => ({ items: Array.from({ length: count }, (_unused, index) => tag(index + 1)), nextCursor: null, trace_id: 'a'.repeat(32) });
  const oldTokens = (structured: ReturnType<typeof page>) => {
    const markdown = ['Tags of the workspace:', ...structured.items.map((item) => `- **${item.name}** · ${item.color} · \`${item.id}\``), `trace_id: \`${structured.trace_id}\``].join('\n');
    return estimateTokens(JSON.stringify(structured).length + markdown.length);
  };

  it('[mcp:budget-counts-json-once] responseTokens is the estimate of the JSON of the object alone', () => {
    const structured = page(3);
    expect(responseTokens(structured)).toBe(estimateTokens(JSON.stringify(structured).length));
    expect(responseTokens(structured)).toBeLessThan(oldTokens(structured));
  });

  it('[mcp:budget-counts-json-once] with the same limit, a page takes more items than with the old rule (JSON plus Markdown)', () => {
    const limit = 600;
    const now = largestFitting(1, 200, (n) => responseTokens(page(n)) <= limit);
    const before = largestFitting(1, 200, (n) => oldTokens(page(n)) <= limit);
    expect(responseTokens(page(now))).toBeLessThanOrEqual(limit);
    expect(responseTokens(page(now + 1))).toBeGreaterThan(limit);
    expect(now).toBeGreaterThan(before);
  });
});
