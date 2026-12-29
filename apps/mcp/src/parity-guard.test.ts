import { describe, expect, it } from 'vitest';
import { assertTextEqualsStructured, callTool, createTestMcp, ToolResult } from '../test-kit/harness.ts';

const structured = { items: [], nextCursor: null, trace_id: 'a'.repeat(32) };
const result = (content: unknown[]) => ToolResult.parse({ content, structuredContent: structured });

describe('[mcp:parity-guard-in-kits] the guard of the harness', () => {
  it('[mcp:parity-guard-in-kits] accepts one text block with the JSON of structuredContent', () => {
    const ok = result([{ type: 'text', text: JSON.stringify(structured) }]);
    expect(assertTextEqualsStructured(ok)).toBe(ok);
  });

  it('[mcp:parity-guard-in-kits] refuses a text different from the JSON, two blocks, no block, a block that is not text and no structuredContent', () => {
    expect(() => assertTextEqualsStructured(result([{ type: 'text', text: 'Tags of the workspace:' }]))).toThrow('not the JSON of structuredContent');
    expect(() => assertTextEqualsStructured(result([{ type: 'text', text: JSON.stringify(structured, null, 2) }]))).toThrow('not the JSON of structuredContent');
    expect(() => assertTextEqualsStructured(result([{ type: 'text', text: JSON.stringify(structured) }, { type: 'text', text: 'more' }]))).toThrow('exactly one content block');
    expect(() => assertTextEqualsStructured(result([]))).toThrow('exactly one content block');
    expect(() => assertTextEqualsStructured(result([{ type: 'image', data: 'AA==', mimeType: 'image/png' }]))).toThrow('must be a text block');
    expect(() => assertTextEqualsStructured(ToolResult.parse({ content: [{ type: 'text', text: '{}' }] }))).toThrow('no structuredContent');
  });

  it('[mcp:parity-guard-in-kits] every callTool goes through it: a tool call over HTTP, success and error, comes out checked', async () => {
    const { app } = createTestMcp({ core: { listHierarchyInScope: () => Promise.resolve({ places: [{ kind: 'workspace' as const, path: [] }], nodes: [] }) } });
    const ok = await callTool(app, 'list_hierarchy');
    expect(ok.content).toEqual([{ type: 'text', text: JSON.stringify(ok.structuredContent) }]);
    const failed = await callTool(app, 'get_item', {});
    expect(failed.isError).toBe(true);
    expect(failed.content).toEqual([{ type: 'text', text: JSON.stringify(failed.structuredContent) }]);
  });
});
