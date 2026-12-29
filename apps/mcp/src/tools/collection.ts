import { CURSOR_MAX_LENGTH } from '@physalis/contracts';
import { requestHash, type CanonicalValue } from '@physalis/core';
import { largestFitting, responseTokens } from '../budget.ts';
import { decodeMcpCursor, encodeMcpCursor, type CollectionTool } from '../cursors.ts';
import type { ToolContext } from './define.ts';

export function pageCollection<Item extends CanonicalValue, Structured extends Record<string, unknown>>(
  tool: ToolContext,
  options: {
    readonly kind: CollectionTool;
    readonly all: readonly Item[];
    readonly cursor: string | undefined;
    readonly render: (items: Item[], nextCursor: string | null) => Structured;
  },
): Structured {
  const { all, cursor, kind } = options;
  const scope = { kind, fingerprint: requestHash(`mcp_${kind}_list`, [...all]) } as const;
  const offset = cursor === undefined ? 0 : decodeMcpCursor(cursor, scope);
  const rest = all.slice(offset);
  const render = (count: number): Structured => {
    const next = offset + count < all.length ? encodeMcpCursor(scope, offset + count) : null;
    return options.render(rest.slice(0, count), next);
  };
  const count = largestFitting(Math.min(1, rest.length), rest.length, (n) => fitsLimit(tool, render(n)));
  return render(count);
}

export interface CorePage<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
}

export function fitsLimit(tool: ToolContext, structured: Record<string, unknown>): boolean {
  return responseTokens(structured) <= tool.responseTokenLimit;
}

export async function pageFromCore<Item, Structured extends Record<string, unknown>>(
  tool: ToolContext,
  page: CorePage<Item>,
  fetchPage: (limit: number) => Promise<CorePage<Item>>,
  render: (items: Item[], nextCursor: string | null) => Structured,
): Promise<Structured> {
  const total = page.items.length;
  const count = largestFitting(Math.min(1, total), total, (n) =>
    fitsLimit(tool, n === total ? render([...page.items], page.nextCursor) : render(page.items.slice(0, n), 'x'.repeat(CURSOR_MAX_LENGTH))),
  );
  if (count === total) return render([...page.items], page.nextCursor);
  const cut = await fetchPage(count);
  return render([...cut.items], cut.nextCursor);
}
