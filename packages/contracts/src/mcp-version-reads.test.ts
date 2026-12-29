import { describe, expect, it } from 'vitest';
import { GetDocVersionToolInput, GetDocVersionToolOutput, ListDocVersionsToolInput, ListDocVersionsToolOutput, MCP_TOOL_NAMES, McpDocVersion, McpDocVersionOrigin } from './index.ts';

const DOC = '019a0000-0000-7000-8000-000000003110';
const VERSION = '019a0000-0000-7000-8000-000000003120';
const SESSION = '019a0000-0000-7000-8000-000000003130';
const ACTOR = '019a0000-0000-7000-8000-000000003140';
const TRACE_ID = 'b'.repeat(32);
const version = {
  id: VERSION,
  seq: 3,
  via: 'mcp',
  authors: [{ id: ACTOR, name: 'Agent', kind: 'agent' }],
  createdAt: '2026-11-30T12:00:00.000Z',
  updatedAt: '2026-11-30T12:00:00.000Z',
  summary: { added: 1, removed: 0, changed: 1 },
  origin: { kind: 'session', sessionId: SESSION, sessionName: 'Import' },
  current: true,
} as const;

describe('[contracts:mcp-version-reads] the version history reads of the MCP', () => {
  it('[contracts:mcp-version-reads] list_doc_versions and get_doc_version come right before the two attachment reads in MCP_TOOL_NAMES, in order', () => {
    expect(MCP_TOOL_NAMES.slice(-7, -5)).toEqual(['list_doc_versions', 'get_doc_version']);
    expect(MCP_TOOL_NAMES).toHaveLength(59);
  });

  it('[contracts:mcp-version-reads] list_doc_versions takes the doc by ref or by id, the cursor and the limit', () => {
    expect(ListDocVersionsToolInput.parse({ doc: 'DOC-4' })).toEqual({ doc: 'DOC-4', limit: 20 });
    expect(ListDocVersionsToolInput.parse({ doc: DOC, cursor: 'abc', limit: 50 })).toEqual({ doc: DOC, cursor: 'abc', limit: 50 });
    expect(ListDocVersionsToolInput.safeParse({ doc: '' }).success).toBe(false);
    expect(ListDocVersionsToolInput.safeParse({ doc: 'DOC-4', limit: 0 }).success).toBe(false);
    expect(ListDocVersionsToolInput.safeParse({ doc: 'DOC-4', limit: 51 }).success).toBe(false);
    expect(ListDocVersionsToolInput.safeParse({ doc: 'DOC-4', cursor: '' }).success).toBe(false);
  });

  it('[contracts:mcp-version-reads] get_doc_version requires the doc and a uuid version, compares with the previous one by default and takes the cursor and the offset', () => {
    expect(GetDocVersionToolInput.parse({ doc: 'DOC-4', versionId: VERSION })).toEqual({ doc: 'DOC-4', versionId: VERSION, compare: 'previous' });
    const all = { doc: DOC, versionId: VERSION, compare: 'current', cursor: 'abc', offset: 120 };
    expect(GetDocVersionToolInput.parse(all)).toEqual(all);
    expect(GetDocVersionToolInput.safeParse({ versionId: VERSION }).success).toBe(false);
    expect(GetDocVersionToolInput.safeParse({ doc: 'DOC-4', versionId: 'v3' }).success).toBe(false);
    expect(GetDocVersionToolInput.safeParse({ doc: 'DOC-4', versionId: VERSION, compare: 'base' }).success).toBe(false);
    expect(GetDocVersionToolInput.safeParse({ doc: 'DOC-4', versionId: VERSION, offset: -1 }).success).toBe(false);
  });

  it('[contracts:mcp-version-reads] a version of the MCP never carries the Brain conversation nor the message', () => {
    expect(McpDocVersion.parse(version)).toEqual(version);
    expect(McpDocVersionOrigin.parse({ kind: 'brain' })).toEqual({ kind: 'brain' });
    expect(McpDocVersionOrigin.safeParse({ kind: 'brain', conversationId: DOC, messageId: VERSION }).success).toBe(false);
    expect(McpDocVersion.safeParse({ ...version, origin: { kind: 'brain', conversationId: null, messageId: null } }).success).toBe(false);
    expect(McpDocVersion.safeParse({ ...version, conversationId: DOC }).success).toBe(false);
  });

  it('[contracts:mcp-version-reads] the outputs carry the page, the text cut and the passages, with the trace_id', () => {
    const list = { items: [version], nextCursor: null, current: VERSION, trace_id: TRACE_ID };
    expect(ListDocVersionsToolOutput.parse(list)).toEqual(list);
    expect(ListDocVersionsToolOutput.safeParse({ ...list, trace_id: undefined }).success).toBe(false);
    const read = {
      version,
      compare: 'previous',
      comparedWith: null,
      text: { offset: 0, end: 7, length: 7, contentMd: 'Text.\n' },
      nextOffset: null,
      hunks: [{ id: `p:${'0'.repeat(16)}`, kind: 'added', before: [], after: [{ id: null, markdown: 'Text.' }] }],
      hunkCount: 1,
      hunkStart: 0,
      nextCursor: null,
      trace_id: TRACE_ID,
    };
    expect(GetDocVersionToolOutput.parse(read)).toEqual(read);
    expect(GetDocVersionToolOutput.parse({ ...read, text: null, hunks: [] }).text).toBeNull();
    expect(GetDocVersionToolOutput.safeParse({ ...read, hunkStart: undefined }).success).toBe(false);
    expect(GetDocVersionToolOutput.safeParse({ ...read, hunkStart: -1 }).success).toBe(false);
  });
});
