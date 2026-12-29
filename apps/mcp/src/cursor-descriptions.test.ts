import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { defineTool, type Tool } from './tools/define.ts';
import { TOOLS } from './tools/index.ts';

const Branch = z.object({ properties: z.record(z.string(), z.unknown()).optional() });
const Announced = z.object({ anyOf: z.array(Branch) });

function hasCursor(tool: Tool): boolean {
  return Announced.parse(tool.outputSchema).anyOf.some((branch) => branch.properties !== undefined && 'nextCursor' in branch.properties);
}

function cursorGuard(tools: readonly Tool[]) {
  const paginated = tools.filter(hasCursor);
  return { paginated: paginated.map((tool) => tool.name), silent: paginated.filter((tool) => !tool.description.includes('nextCursor')).map((tool) => tool.name) };
}

const PAGINATED_TODAY = [
  'search',
  'get_item',
  'list_tasks',
  'list_hierarchy',
  'list_actors',
  'list_tags',
  'list_docs',
  'list_comments',
  'get_task_activity',
  'find_tasks',
  'list_doc_versions',
  'get_doc_version',
  'read_attachment',
  'list_references',
];

describe('[mcp:paginated-tools-explain-cursor] the description of a paginated tool explains nextCursor', () => {
  it('[mcp:paginated-tools-explain-cursor] passes with the tools of today and finds the 14 paginated ones going down the anyOf', () => {
    const { paginated, silent } = cursorGuard(TOOLS);
    expect(silent).toEqual([]);
    expect([...paginated].sort()).toEqual([...PAGINATED_TODAY].sort());
    expect(paginated.length).toBeGreaterThanOrEqual(14);
  });

  it('[mcp:paginated-tools-explain-cursor] refuses an example tool with nextCursor in the output and a description without it', () => {
    const example = (description: string) =>
      defineTool({
        name: 'list_tags',
        title: 'Example',
        description,
        readOnly: true,
        input: z.object({}),
        output: z.object({ items: z.array(z.string()), nextCursor: z.string().nullable(), trace_id: z.string() }),
        run: () => Promise.resolve({ items: [], nextCursor: null, trace_id: 'a'.repeat(32) }),
      });
    expect(cursorGuard([example('Lists things. It paginates by cursor.')]).silent).toEqual(['list_tags']);
    expect(cursorGuard([example('Lists things: when nextCursor is not null, repeat the call with it as cursor.')]).silent).toEqual([]);
  });
});
