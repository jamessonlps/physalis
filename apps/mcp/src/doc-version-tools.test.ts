import { DocVersionOutput, ListDocVersionsOutput, MCP_TOOL_NAMES, McpDocVersion, McpDocVersionText, notFound, type DocVersionListItem } from '@physalis/contracts';
import { DomainFailure, type Core } from '@physalis/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { callTool, createTestMcp, errorOf, field, listTools } from '../test-kit/harness.ts';

const AT = '2026-11-30T12:00:00.000Z';
const SESSION_ID = '019a0000-0000-7000-8000-000000009001';
const versionId = (n: number) => `019a0000-0000-7000-8000-0000000080${String(n).padStart(2, '0')}`;
const AUTHOR = { id: '019a0000-0000-7000-8000-000000001003', name: 'Claude Code', kind: 'agent' as const };

function item(n: number, overrides: Record<string, unknown> = {}): DocVersionListItem {
  return ListDocVersionsOutput.shape.items.element.parse({
    id: versionId(n),
    seq: n,
    via: 'mcp',
    authors: [AUTHOR],
    createdAt: AT,
    updatedAt: AT,
    summary: { added: 1, removed: 0, changed: 0 },
    origin: { kind: 'none' },
    current: false,
    ...overrides,
  });
}

const hunk = (n: number, text: string) => ({ id: `p:${String(n).padStart(16, '0')}`, kind: 'added' as const, before: [], after: [{ id: `b${String(n)}`, markdown: text }] });

function read(contentMd: string, hunks: ReturnType<typeof hunk>[] = []): DocVersionOutput {
  return DocVersionOutput.parse({ version: item(2), contentMd, blocks: [], compare: 'previous', comparedWith: versionId(1), hunks });
}

describe('[mcp:version-read-tools] the version history reads of the agent', () => {
  it('[mcp:version-read-tools] the two reads come right before the two attachment reads (and the three tools of the doc links) in tools/list, read-only, without idempotency key, and say that a version cannot be restored', async () => {
    const { app } = createTestMcp();
    const tools = await listTools(app);
    expect(MCP_TOOL_NAMES.slice(-7, -5)).toEqual(['list_doc_versions', 'get_doc_version']);
    expect(tools.slice(-7, -5).map((tool) => tool.name)).toEqual(['list_doc_versions', 'get_doc_version']);
    for (const tool of tools.slice(-7, -5)) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      expect(tool.inputSchema.required ?? []).not.toContain('idempotencyKey');
      expect(tool.inputSchema.required).toContain('doc');
      expect(tool.description).toContain('You cannot restore a version');
      expect(tool.description).toContain('Read: always allowed inside the places of your connection.');
    }
    expect(tools.some((tool) => /restore_doc_version|restore_version/.test(tool.name))).toBe(false);
  });

  it('[mcp:version-read-tools] list_doc_versions passes the doc, the cursor and the limit to the core and lists the versions with the session undo', async () => {
    const calls: unknown[] = [];
    const core: Partial<Core> = {
      listDocVersions: (_ctx, doc, input) => {
        calls.push([doc, input]);
        return Promise.resolve(
          ListDocVersionsOutput.parse({
          items: [
            item(3, { via: 'undo', origin: { kind: 'session', sessionId: SESSION_ID, sessionName: 'Import' }, current: true, authors: [{ ...AUTHOR, name: 'Ana', kind: 'user' }] }),
            item(2, { origin: { kind: 'session', sessionId: SESSION_ID, sessionName: 'Import' } }),
          ],
          nextCursor: 'next-1',
          current: versionId(3),
          }),
        );
      },
    };
    const { app } = createTestMcp({ core });
    const result = await callTool(app, 'list_doc_versions', { doc: 'DOC-7', limit: 2, cursor: 'c-0' });
    expect(result.isError).toBeUndefined();
    expect(calls).toEqual([['DOC-7', { cursor: 'c-0', limit: 2 }]]);
    expect(field(result, 'items', z.array(McpDocVersion)).map((version) => [version.seq, version.via])).toEqual([
      [3, 'undo'],
      [2, 'mcp'],
    ]);
    expect(result.structuredContent?.['current']).toBe(versionId(3));
    expect(typeof result.structuredContent?.['nextCursor']).toBe('string');
    expect(field(result, 'items', z.array(McpDocVersion)).map((version) => version.origin)).toEqual([
      { kind: 'session', sessionId: SESSION_ID, sessionName: 'Import' },
      { kind: 'session', sessionId: SESSION_ID, sessionName: 'Import' },
    ]);
    expect(field(result, 'items', z.array(McpDocVersion))[0]).toMatchObject({ via: 'undo', current: true, authors: [{ name: 'Ana', kind: 'user' }] });
  });

  it('[mcp:version-read-tools] the Brain origin keeps only its kind: no conversation nor message reaches the agent', async () => {
    const core: Partial<Core> = {
      listDocVersions: () =>
        Promise.resolve(
          ListDocVersionsOutput.parse({
          items: [item(2, { via: 'brain', origin: { kind: 'brain', conversationId: '019a0000-0000-7000-8000-000000009101', messageId: '019a0000-0000-7000-8000-000000009102' } })],
          nextCursor: null,
          current: versionId(2),
          }),
        ),
    };
    const { app } = createTestMcp({ core });
    const result = await callTool(app, 'list_doc_versions', { doc: 'DOC-7' });
    expect(field(result, 'items', z.array(McpDocVersion))[0]?.origin).toEqual({ kind: 'brain' });
    expect(JSON.stringify(result)).not.toContain('9101');
    expect(JSON.stringify(result)).not.toContain('9102');
    expect(field(result, 'items', z.array(McpDocVersion))[0]?.via).toBe('brain');
  });

  it('[mcp:version-read-tools] a doc the core does not show is not_found, with the trace', async () => {
    const core: Partial<Core> = {
      listDocVersions: () => Promise.reject(new DomainFailure(notFound('doc'))),
      readDocVersion: () => Promise.reject(new DomainFailure(notFound('doc'))),
    };
    const { app } = createTestMcp({ core });
    const list = await callTool(app, 'list_doc_versions', { doc: 'DOC-99' });
    expect(list.isError).toBe(true);
    expect(errorOf(list).code).toBe('not_found');
    const one = await callTool(app, 'get_doc_version', { doc: 'DOC-99', versionId: versionId(1) });
    expect(errorOf(one).code).toBe('not_found');
    expect(errorOf(one).traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('[mcp:version-read-tools] get_doc_version passes the comparison and brings the text and the passages when they fit', async () => {
    const calls: unknown[] = [];
    const core: Partial<Core> = {
      readDocVersion: (_ctx, doc, id, input) => {
        calls.push([doc, id, input]);
        return Promise.resolve(read('A.\n\nB.', [hunk(1, 'B.')]));
      },
    };
    const { app } = createTestMcp({ core });
    const result = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), compare: 'current' });
    expect(calls).toEqual([['DOC-7', versionId(2), { compare: 'current' }]]);
    expect(field(result, 'text', McpDocVersionText)).toEqual({ offset: 0, end: 6, length: 6, contentMd: 'A.\n\nB.' });
    expect(result.structuredContent?.['nextOffset']).toBeNull();
    expect(result.structuredContent?.['hunkCount']).toBe(1);
    expect(result.structuredContent?.['nextCursor']).toBeNull();
    expect(result.structuredContent).toMatchObject({ hunkStart: 0, hunks: [{ kind: 'added', after: [{ markdown: 'B.' }] }] });
  });

  it('[mcp:version-read-tools] the first version (compared with nothing) of an empty doc, and a restored version that removed a block', async () => {
    const restored = DocVersionOutput.parse({
      version: item(3, { via: 'restore', origin: { kind: 'restore', versionId: versionId(1), seq: 1, createdAt: AT } }),
      contentMd: '',
      blocks: [],
      compare: 'previous',
      comparedWith: null,
      hunks: [{ id: 'p:0000000000000009', kind: 'removed', before: [{ id: 'b9', markdown: 'Removed.' }], after: [] }],
    });
    const core: Partial<Core> = { readDocVersion: () => Promise.resolve(restored) };
    const { app } = createTestMcp({ core });
    const result = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(3) });
    expect(field(result, 'text', McpDocVersionText)).toEqual({ offset: 0, end: 0, length: 0, contentMd: '' });
    expect(result.structuredContent?.['comparedWith']).toBeNull();
    expect(result.structuredContent?.['hunkCount']).toBe(1);
    expect(field(result, 'version', McpDocVersion).origin).toEqual({ kind: 'restore', versionId: versionId(1), seq: 1, createdAt: AT });
    expect(result.structuredContent).toMatchObject({ hunkStart: 0, hunks: [{ kind: 'removed', before: [{ markdown: 'Removed.' }], after: [] }] });
    expect((await listTools(app)).find((tool) => tool.name === 'get_doc_version')?.description).toContain('null on the first version compared with the previous one, when everything is added');
  });

  it('[mcp:version-read-tools] a doc without versions, a version without author written over a while, and the comparison with the current one', async () => {
    const quiet = item(4, { authors: [], updatedAt: '2026-11-30T12:09:00.000Z' });
    const core: Partial<Core> = {
      listDocVersions: (_ctx, doc) => Promise.resolve(ListDocVersionsOutput.parse(doc === 'DOC-1' ? { items: [], nextCursor: null, current: null } : { items: [quiet], nextCursor: null, current: quiet.id })),
      readDocVersion: () => Promise.resolve(DocVersionOutput.parse({ version: quiet, contentMd: 'A.', blocks: [], compare: 'current', comparedWith: versionId(9), hunks: [] })),
    };
    const { app } = createTestMcp({ core });
    expect((await callTool(app, 'list_doc_versions', { doc: 'DOC-1' })).structuredContent).toMatchObject({ items: [], nextCursor: null, current: null });
    const listed = field(await callTool(app, 'list_doc_versions', { doc: 'DOC-7' }), 'items', z.array(McpDocVersion));
    expect(listed[0]).toMatchObject({ authors: [], createdAt: AT, updatedAt: '2026-11-30T12:09:00.000Z' });
    const compared = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: quiet.id, compare: 'current' });
    expect(compared.structuredContent).toMatchObject({ compare: 'current', comparedWith: versionId(9), hunks: [], hunkCount: 0, hunkStart: 0 });
  });

  it('[mcp:version-read-tools] a long text is cut by offset: the next call goes on where the previous one stopped', async () => {
    const content = Array.from({ length: 400 }, (_unused, index) => `Paragraph ${String(index)} with a reasonably long text.`).join('\n\n');
    const core: Partial<Core> = { readDocVersion: () => Promise.resolve(read(content)) };
    const { app } = createTestMcp({ core, deps: { responseTokenLimit: 1000 } });
    const first = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2) });
    const firstText = field(first, 'text', McpDocVersionText);
    const next = z.int().parse(first.structuredContent?.['nextOffset']);
    expect(firstText.end).toBe(next);
    expect(next).toBeLessThan(content.length);
    expect((await listTools(app)).find((tool) => tool.name === 'get_doc_version')?.description).toContain('when the text is cut, nextOffset says where it goes on (call again with offset)');
    const second = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), offset: next });
    expect(field(second, 'text', McpDocVersionText).offset).toBe(next);
    expect(content.startsWith(firstText.contentMd + field(second, 'text', McpDocVersionText).contentMd.slice(0, 10))).toBe(true);
  });

  it('[mcp:version-read-tools] an offset beyond the text is a validation error on offset', async () => {
    const core: Partial<Core> = { readDocVersion: () => Promise.resolve(read('Short.')) };
    const { app } = createTestMcp({ core });
    const result = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), offset: 7 });
    expect(errorOf(result).code).toBe('validation');
    expect(JSON.stringify(errorOf(result))).toContain('offset');
  });

  it('[mcp:version-read-tools] a malformed versionId, an invalid compare, a missing doc and the call with {} are validation errors that never reach the core', async () => {
    let calls = 0;
    const core: Partial<Core> = {
      readDocVersion: () => {
        calls += 1;
        return Promise.resolve(read('Short.'));
      },
      listDocVersions: () => {
        calls += 1;
        return Promise.resolve(ListDocVersionsOutput.parse({ items: [], nextCursor: null, current: null }));
      },
    };
    const { app } = createTestMcp({ core });
    for (const args of [{ doc: 'DOC-7', versionId: 'not-a-uuid' }, { doc: 'DOC-7', versionId: versionId(2), compare: 'next' }, { versionId: versionId(2) }, {}]) {
      expect(errorOf(await callTool(app, 'get_doc_version', args)).code, JSON.stringify(args)).toBe('validation');
    }
    expect(errorOf(await callTool(app, 'list_doc_versions', {})).code).toBe('validation');
    expect(calls).toBe(0);
  });

  it('[mcp:version-read-tools] many passages go on by cursor, without the text, and a cursor of another comparison is stale', async () => {
    const hunks = Array.from({ length: 60 }, (_unused, index) => hunk(index + 1, `Block ${String(index)} ${'x'.repeat(120)}`));
    let current = read('Short.', hunks);
    const core: Partial<Core> = { readDocVersion: () => Promise.resolve(current) };
    const { app } = createTestMcp({ core, deps: { responseTokenLimit: 1000 } });
    const first = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2) });
    const cursor = z.string().parse(first.structuredContent?.['nextCursor']);
    const firstCount = z.array(z.unknown()).parse(first.structuredContent?.['hunks']).length;
    expect(firstCount).toBeLessThan(60);
    expect(first.structuredContent?.['hunkStart']).toBe(0);
    const second = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), cursor });
    expect(second.structuredContent?.['text']).toBeNull();
    expect(second.structuredContent?.['hunkStart']).toBe(firstCount);
    expect(z.array(z.object({ id: z.string() })).parse(second.structuredContent?.['hunks'])[0]?.id).toBe(hunks[firstCount]?.id);
    current = read('Short.', hunks.slice(1));
    const stale = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), cursor });
    expect(errorOf(stale).code).toBe('validation');
    expect(JSON.stringify(errorOf(stale))).toContain('cursor_stale');
  });
});

describe('[mcp:facts-from-text-as-fields] get_doc_version hunkStart', () => {
  it('[mcp:facts-from-text-as-fields] hunkStart is 0 on the first page and the count of the passages already read on the next one, in both channels', async () => {
    const hunks = Array.from({ length: 40 }, (_unused, index) => hunk(index + 1, `Passage ${String(index)} ${'y'.repeat(120)}`));
    const core: Partial<Core> = { readDocVersion: () => Promise.resolve(read('', hunks)) };
    const { app } = createTestMcp({ core, deps: { responseTokenLimit: 1000 } });
    const first = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2) });
    const page = z.object({ hunkStart: z.int(), hunkCount: z.int(), hunks: z.array(z.object({ id: z.string() })), nextCursor: z.string().nullable() });
    const one = page.parse(first.structuredContent);
    expect(one.hunkStart).toBe(0);
    expect(one.hunkCount).toBe(40);
    expect(one.hunks.length).toBeGreaterThan(0);
    expect(one.hunks.length).toBeLessThan(40);
    expect(first.content).toEqual([{ type: 'text', text: JSON.stringify(first.structuredContent) }]);

    const second = await callTool(app, 'get_doc_version', { doc: 'DOC-7', versionId: versionId(2), cursor: z.string().parse(one.nextCursor) });
    const two = page.parse(second.structuredContent);
    expect(two.hunkStart).toBe(one.hunks.length);
    expect(two.hunks[0]?.id).toBe(hunks[one.hunks.length]?.id);
    expect(JSON.stringify(second.structuredContent)).toContain(`"hunkStart":${String(one.hunks.length)}`);
  });
});
