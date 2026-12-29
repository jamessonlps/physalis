import {
  AgentFileText,
  BeginDownloadToolOutput,
  ErrorResponse,
  FileId,
  validation,
  type AgentDownloadTicket,
  type FileTextExtraction,
  type McpFileSummary,
} from '@physalis/contracts';
import { DomainFailure, StorageFailure, type Core } from '@physalis/core';
import { redactMcpTicketPath } from '@physalis/telemetry';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { callTool, createTestMcp, errorOf, listTools, MCP_URL } from '../test-kit/harness.ts';
import { responseTokens } from './budget.ts';
import { encodeMcpCursor } from './cursors.ts';
import { MCP_DOWNLOADS_PREFIX, MCP_UPLOADS_PREFIX } from './deps.ts';

const FILE_ID = FileId.parse('019a0000-0000-7000-8000-000000009002');
const OTHER_FILE_ID = FileId.parse('019a0000-0000-7000-8000-000000009003');
const FILE: McpFileSummary = { id: FILE_ID, ref: 'FILE-1', name: 'résumé "final".pdf', mimeType: 'application/pdf', sizeBytes: 11 };
const TICKET = 'Tk3_download-ticket-for-tests-0123456789abc';

const TICKET_DATA: AgentDownloadTicket = { ticket: TICKET, expiresAt: '2026-11-08T12:05:00.000Z', file: FILE };

function fileText(overrides: Partial<AgentFileText> = {}): AgentFileText {
  return { file: FILE, extraction: 'text', truncated: false, generation: 3, text: 'hello', ...overrides };
}

const Page = z.object({
  file: z.looseObject({ id: z.string() }),
  extraction: z.string(),
  truncated: z.boolean(),
  text: z.string(),
  offset: z.int(),
  totalLength: z.int(),
  nextCursor: z.string().nullable(),
  trace_id: z.string(),
});

async function readAllPages(app: ReturnType<typeof createTestMcp>['app'], fileRef: string) {
  const pages: z.infer<typeof Page>[] = [];
  let cursor: string | undefined;
  do {
    const result = await callTool(app, 'read_attachment', { fileRef, ...(cursor === undefined ? {} : { cursor }) });
    expect(result.isError).toBeUndefined();
    const page = Page.parse(result.structuredContent);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
    expect(pages.length).toBeLessThan(500);
  } while (cursor !== undefined);
  return pages;
}

describe('[mcp:ticket-paths-redacted] the single-use URL prefixes of the MCP are the ones the telemetry redacts', () => {
  it('[mcp:ticket-paths-redacted] both prefixes followed by a ticket come out clean, whole URL included, and the ticket is gone', () => {
    for (const prefix of [MCP_UPLOADS_PREFIX, MCP_DOWNLOADS_PREFIX]) {
      expect(redactMcpTicketPath(`${prefix}/${TICKET}`)).toBe(`${prefix}/{ticket}`);
      expect(redactMcpTicketPath(`http://127.0.0.1:3001${prefix}/${TICKET}`)).toBe(`http://127.0.0.1:3001${prefix}/{ticket}`);
      expect(redactMcpTicketPath(`${prefix}/${TICKET}`)).not.toContain(TICKET);
    }
  });
});

describe('[mcp:begin-download-tool] begin_download', () => {
  it('[mcp:begin-download-tool] the URL is the local origin, /mcp/downloads/ and the ticket the core minted, with GET, the file and the trace_id', async () => {
    const agentBeginDownload = vi.fn(() => Promise.resolve(TICKET_DATA));
    const { app } = createTestMcp({ core: { agentBeginDownload } });
    const result = await callTool(app, 'begin_download', { fileRef: 'FILE-1' });
    expect(result.isError).toBeUndefined();
    const output = BeginDownloadToolOutput.parse(result.structuredContent);
    expect(output.downloadUrl).toBe(`${new URL(MCP_URL).origin}${MCP_DOWNLOADS_PREFIX}/${TICKET}`);
    expect(output.method).toBe('GET');
    expect(output.expiresAt).toBe(TICKET_DATA.expiresAt);
    expect(output.file).toEqual(FILE);
    expect(output.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify({ ...result.structuredContent, downloadUrl: '' })).not.toContain(TICKET);
  });

  it('[mcp:begin-download-tool] the fileRef goes to the core as it came (the id and the ref alike), with the token context, with no session and no idempotency key', async () => {
    const calls: { context: unknown; input: unknown; now: Date | undefined }[] = [];
    const agentBeginDownload: Core['agentBeginDownload'] = (context, input, now) => {
      calls.push({ context, input, now });
      return Promise.resolve(TICKET_DATA);
    };
    const { app, clock } = createTestMcp({ core: { agentBeginDownload } });
    await callTool(app, 'begin_download', { fileRef: 'FILE-1' });
    await callTool(app, 'begin_download', { fileRef: FILE_ID });
    expect(calls.map((call) => call.input)).toEqual([{ fileRef: 'FILE-1' }, { fileRef: FILE_ID }]);
    expect(z.object({ tokenId: z.string(), actorId: z.string(), workspaceId: z.string() }).safeParse(calls[0]?.context).success).toBe(true);
    expect(calls[0]?.context).not.toHaveProperty('sessionId');
    expect(calls[0]?.now).toEqual(clock.now());
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'begin_download');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.inputSchema.required).toEqual(['fileRef']);
  });

  it('[mcp:begin-download-tool] the description says the deadline, the single use, the ceiling, the curl with -f, that HEAD is refused and what clients without a shell do', async () => {
    const { app } = createTestMcp();
    const description = (await listTools(app)).find((candidate) => candidate.name === 'begin_download')?.description ?? '';
    for (const part of [
      '5 minutes',
      'single-use',
      'At most 20 unused URLs per connection',
      'It is a read: always allowed inside the places of your connection',
      '`curl -fsS -o <file name> "<downloadUrl>"`',
      'without it, an error response is saved as the content of the file',
      'a HEAD request is refused (405) and does not spend it',
      '`read_attachment`',
    ]) {
      expect(description).toContain(part);
    }
  });

  it('[mcp:begin-download-tool] the ceiling of tickets is a validation on fileRef with its hint, and not_found stays not_found of a file', async () => {
    const agentBeginDownload = vi
      .fn()
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['fileRef'], code: 'download_tickets_limit' }])))
      .mockRejectedValueOnce(new DomainFailure({ kind: 'not_found', resource: 'file' }))
      .mockRejectedValueOnce(new StorageFailure('unavailable'));
    const { app } = createTestMcp({ core: { agentBeginDownload } });
    const limited = await callTool(app, 'begin_download', { fileRef: 'FILE-1' });
    expect(limited.isError).toBe(true);
    expect(errorOf(limited)).toMatchObject({ code: 'validation', details: { issues: [{ path: ['fileRef'], code: 'download_tickets_limit' }] } });
    expect(errorOf(limited).message).toContain('20 unused download URLs');
    const missing = await callTool(app, 'begin_download', { fileRef: 'FILE-9' });
    expect(errorOf(missing)).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
    const storage = await callTool(app, 'begin_download', { fileRef: 'FILE-1' });
    expect(errorOf(storage).code).toBe('storage_unavailable');
  });

  it('[mcp:begin-download-tool] a malformed fileRef never reaches the core', async () => {
    const agentBeginDownload = vi.fn(() => Promise.resolve(TICKET_DATA));
    const { app } = createTestMcp({ core: { agentBeginDownload } });
    for (const fileRef of ['TASK-1', 'FILE-0', '']) {
      const result = await callTool(app, 'begin_download', { fileRef });
      expect(errorOf(result).code).toBe('validation');
    }
    expect(agentBeginDownload).not.toHaveBeenCalled();
  });
});

describe('[mcp:read-attachment-tool] read_attachment', () => {
  const LONG = Array.from({ length: 400 }, (_, index) => `Paragraph number ${String(index)} with some words in it.`).join('\n\n');

  it('[mcp:read-attachment-tool] a long text comes in pages that fit the limit, each with nextCursor until the last one, and the pages joined are the whole text', async () => {
    const asked: unknown[] = [];
    const agentReadFileText: Core['agentReadFileText'] = (_context, input) => {
      asked.push(input);
      return Promise.resolve(fileText({ text: LONG }));
    };
    const { app, deps } = createTestMcp({ core: { agentReadFileText }, deps: { responseTokenLimit: 600 } });
    const pages = await readAllPages(app, 'FILE-1');
    expect(pages.length).toBeGreaterThan(5);
    expect(pages.map((page) => page.text).join('')).toBe(LONG);
    let expectedOffset = 0;
    for (const [index, page] of pages.entries()) {
      expect(page.offset).toBe(expectedOffset);
      expect(page.totalLength).toBe(Array.from(LONG).length);
      expect(page.extraction).toBe('text');
      expect(responseTokens(page)).toBeLessThanOrEqual(deps.responseTokenLimit);
      const more = Array.from(LONG).slice(expectedOffset + Array.from(page.text).length, expectedOffset + Array.from(page.text).length + 4).join('');
      if (page.nextCursor !== null) expect(responseTokens({ ...page, text: `${page.text}${more}` })).toBeGreaterThan(deps.responseTokenLimit);
      expect(page.nextCursor === null).toBe(index === pages.length - 1);
      expectedOffset += Array.from(page.text).length;
    }
    expect(expectedOffset).toBe(Array.from(LONG).length);
    expect(asked).toHaveLength(pages.length);
    expect(asked.every((input) => JSON.stringify(input) === JSON.stringify({ fileRef: 'FILE-1' }))).toBe(true);
  });

  it('[mcp:read-attachment-tool] a short text comes whole in one page with no cursor, and the file and the truncated flag come along', async () => {
    const { app } = createTestMcp({ core: { agentReadFileText: () => Promise.resolve(fileText({ truncated: true })) } });
    const result = await callTool(app, 'read_attachment', { fileRef: FILE_ID });
    expect(Page.parse(result.structuredContent)).toMatchObject({ file: FILE, extraction: 'text', truncated: true, text: 'hello', offset: 0, totalLength: 5, nextCursor: null });
  });

  it('[mcp:read-attachment-tool] an emoji on the edge of a page is never split: every page is well formed and the pages joined are the text', async () => {
    const emoji = '😀'.repeat(2000);
    const { app } = createTestMcp({ core: { agentReadFileText: () => Promise.resolve(fileText({ text: emoji })) }, deps: { responseTokenLimit: 300 } });
    const pages = await readAllPages(app, 'FILE-1');
    expect(pages.length).toBeGreaterThan(3);
    for (const page of pages) {
      expect(page.text.isWellFormed()).toBe(true);
      expect(Array.from(page.text).every((point) => point === '😀')).toBe(true);
    }
    expect(pages.map((page) => page.text).join('')).toBe(emoji);
    const odd = createTestMcp({ core: { agentReadFileText: () => Promise.resolve(fileText({ text: emoji })) }, deps: { responseTokenLimit: 301 } });
    expect((await readAllPages(odd.app, 'FILE-1')).map((page) => page.text).join('')).toBe(emoji);
  });

  it('[mcp:read-attachment-tool] a page always advances by at least one code point, even when the limit is smaller than the page', async () => {
    const { app } = createTestMcp({ core: { agentReadFileText: () => Promise.resolve(fileText({ text: 'abc' })) }, deps: { responseTokenLimit: 1 } });
    const pages = await readAllPages(app, 'FILE-1');
    expect(pages.map((page) => page.text)).toEqual(['a', 'b', 'c']);
  });

  it('[mcp:read-attachment-tool] the cursor of another file is cursor_query_mismatch, the one of another generation is cursor_stale, and a malformed or past-the-end one is invalid_cursor', async () => {
    const agentReadFileText = vi.fn(() => Promise.resolve(fileText({ text: LONG })));
    const { app } = createTestMcp({ core: { agentReadFileText }, deps: { responseTokenLimit: 600 } });
    const first = Page.parse((await callTool(app, 'read_attachment', { fileRef: 'FILE-1' })).structuredContent);
    expect(first.nextCursor).not.toBeNull();
    const cursorCode = async (cursor: string) => {
      const result = await callTool(app, 'read_attachment', { fileRef: 'FILE-1', cursor });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe('validation');
      return z.object({ details: z.object({ issues: z.array(z.object({ path: z.array(z.string()), code: z.string() })) }) }).parse(errorOf(result)).details.issues;
    };
    const total = Array.from(LONG).length;
    expect(await cursorCode(encodeMcpCursor({ kind: 'attachment', fileId: OTHER_FILE_ID, generation: 3 }, 10))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(await cursorCode(encodeMcpCursor({ kind: 'attachment', fileId: FILE_ID, generation: 2 }, 10))).toEqual([{ path: ['cursor'], code: 'cursor_stale' }]);
    expect(await cursorCode(encodeMcpCursor({ kind: 'item', taskId: FILE_ID, revision: 1 }, 10))).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect(await cursorCode('not-a-cursor')).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect(await cursorCode(encodeMcpCursor({ kind: 'attachment', fileId: FILE_ID, generation: 3 }, total))).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    expect(await cursorCode(encodeMcpCursor({ kind: 'attachment', fileId: FILE_ID, generation: 3 }, total + 50))).toEqual([{ path: ['cursor'], code: 'invalid_cursor' }]);
    const second = Page.parse((await callTool(app, 'read_attachment', { fileRef: 'FILE-1', cursor: first.nextCursor ?? '' })).structuredContent);
    expect(second.offset).toBe(Array.from(first.text).length);
  });

  it('[mcp:read-attachment-tool] a state with no text (unsupported, empty, too_large, failed, pending) gives an empty text, length 0 and no cursor, and a cursor on it is invalid', async () => {
    for (const extraction of ['unsupported', 'empty', 'too_large', 'failed', 'pending'] as const satisfies readonly FileTextExtraction[]) {
      const core = { agentReadFileText: () => Promise.resolve(fileText({ extraction, text: '', generation: extraction === 'pending' ? null : 3 })) };
      const { app } = createTestMcp({ core });
      const result = await callTool(app, 'read_attachment', { fileRef: 'FILE-1' });
      expect(result.isError).toBeUndefined();
      expect(Page.parse(result.structuredContent)).toMatchObject({ file: FILE, extraction, text: '', offset: 0, totalLength: 0, nextCursor: null });
      const withCursor = await callTool(app, 'read_attachment', { fileRef: 'FILE-1', cursor: encodeMcpCursor({ kind: 'attachment', fileId: FILE_ID, generation: extraction === 'pending' ? 0 : 3 }, 0) });
      expect(errorOf(withCursor).details).toMatchObject({ issues: [{ path: ['cursor'], code: 'invalid_cursor' }] });
    }
  });

  it('[mcp:read-attachment-tool] it is a read of the token: read-only, only the fileRef (and the cursor) as input, and the description covers the types, the states, truncated and the cursor', async () => {
    const { app } = createTestMcp();
    const tool = (await listTools(app)).find((candidate) => candidate.name === 'read_attachment');
    expect(tool?.annotations.readOnlyHint).toBe(true);
    expect(tool?.inputSchema.required).toEqual(['fileRef']);
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual(['cursor', 'fileRef']);
    for (const part of ['PDF, DOCX, plain text, Markdown and CSV', '`pending`', '`empty`', '`unsupported`', '`too_large`', '`failed`', '`truncated`', 'nextCursor', 'begin_download', 'JSON, XML, SVG', 'The headings of a Markdown file are part of the text; the page markers of a PDF are not.']) {
      expect(tool?.description).toContain(part);
    }
  });

  it('[mcp:read-attachment-tool] not_found is the not_found of a file, as for a file that does not exist', async () => {
    const { app } = createTestMcp({ core: { agentReadFileText: () => Promise.reject(new DomainFailure({ kind: 'not_found', resource: 'file' })) } });
    const result = await callTool(app, 'read_attachment', { fileRef: 'FILE-9' });
    expect(ErrorResponse.parse(result.structuredContent).error).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
  });
});

describe('[mcp:downloads-route] GET /mcp/downloads/:ticket', () => {
  const PATH = `${MCP_DOWNLOADS_PREFIX}/${TICKET}`;
  const bytes = (text: string) => new ReadableStream<Uint8Array>({ start: (controller) => { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });

  it('[mcp:downloads-route] a HEAD is refused with 405 and Allow: GET before the core is called, and the same ticket still works afterwards', async () => {
    const agentDownloadByTicket = vi.fn(() => Promise.resolve({ file: FILE, body: bytes('hello world') }));
    const { app } = createTestMcp({ core: { agentDownloadByTicket } });
    const head = await Promise.resolve(app.request(PATH, { method: 'HEAD' }));
    expect(head.status).toBe(405);
    expect(head.headers.get('Allow')).toBe('GET');
    expect(head.headers.get('Cache-Control')).toBe('no-store');
    expect(agentDownloadByTicket).not.toHaveBeenCalled();
    const get = await Promise.resolve(app.request(PATH, { method: 'GET' }));
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('hello world');
    expect(agentDownloadByTicket).toHaveBeenCalledTimes(1);
  });

  it('[mcp:downloads-route] POST, PUT, PATCH and DELETE are 405 with Allow: GET and never reach the core', async () => {
    const agentDownloadByTicket = vi.fn(() => Promise.resolve(null));
    const { app } = createTestMcp({ core: { agentDownloadByTicket } });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await Promise.resolve(app.request(PATH, { method }));
      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET');
      expect(ErrorResponse.parse(await response.json()).error.traceId).toMatch(/^[0-9a-f]{32}$/);
    }
    expect(agentDownloadByTicket).not.toHaveBeenCalled();
  });

  it('[mcp:downloads-route] a disallowed Origin and a Host outside the loopback are 403 without calling the core, with no Bearer token involved', async () => {
    const agentDownloadByTicket = vi.fn(() => Promise.resolve(null));
    const { app } = createTestMcp({ core: { agentDownloadByTicket }, deps: { allowedOrigins: ['http://localhost:5173'] } });
    for (const headers of [{ Origin: 'https://evil.example' }, { Origin: 'null' }, { Origin: 'http://localhost:8080' }]) {
      const response = await Promise.resolve(app.request(PATH, { method: 'GET', headers }));
      expect(response.status).toBe(403);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
    for (const url of ['http://evil.example', 'http://127.0.0.1.evil.example', 'http://[::1]:3001']) {
      const response = await Promise.resolve(app.request(`${url}${PATH}`, { method: 'GET' }));
      expect(response.status).toBe(403);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
    expect(agentDownloadByTicket).not.toHaveBeenCalled();
  });

  it('[mcp:downloads-route] a ticket the core does not accept (null) is 401 with the message to call begin_download again', async () => {
    const { app } = createTestMcp({ core: { agentDownloadByTicket: () => Promise.resolve(null) } });
    const response = await Promise.resolve(app.request(PATH, { method: 'GET' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'unauthenticated', message: 'Invalid, used or expired download URL. Call begin_download again.' });
  });

  it('[mcp:downloads-route] not_found is 404, the storage down is 503 and an unexpected error is 500 with the log and without the ticket', async () => {
    const agentDownloadByTicket = vi
      .fn()
      .mockRejectedValueOnce(new DomainFailure({ kind: 'not_found', resource: 'file' }))
      .mockRejectedValueOnce(new StorageFailure('unavailable'))
      .mockRejectedValueOnce(new Error(`db blew up ${TICKET}`));
    const { app, logs } = createTestMcp({ core: { agentDownloadByTicket } });
    const missing = await Promise.resolve(app.request(PATH, { method: 'GET' }));
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error).toMatchObject({ code: 'not_found', details: { resource: 'file' } });
    expect((await Promise.resolve(app.request(PATH, { method: 'GET' }))).status).toBe(503);
    const unexpected = await Promise.resolve(app.request(PATH, { method: 'GET' }));
    expect(unexpected.status).toBe(500);
    expect(logs.text()).toContain('unexpected error in /mcp/downloads');
    expect(logs.text()).not.toContain(TICKET);
    expect(JSON.stringify(await unexpected.json())).not.toContain(TICKET);
  });

  it('[mcp:downloads-route] the success is 200 with the body of the core and the headers: stored type, length, always attachment, nosniff and no-store', async () => {
    const calls: { ticket: string; traceId: string | null; now: Date }[] = [];
    const agentDownloadByTicket: Core['agentDownloadByTicket'] = (ticket, options) => {
      calls.push({ ticket, ...options });
      return Promise.resolve({ file: FILE, body: bytes('hello world') });
    };
    const { app, clock } = createTestMcp({ core: { agentDownloadByTicket } });
    const response = await Promise.resolve(app.request(PATH, { method: 'GET', headers: { Range: 'bytes=0-3' } }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello world');
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Content-Length')).toBe('11');
    expect(response.headers.get('Content-Disposition')).toBe(`attachment; filename="r_sum_ _final_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.pdf`);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Accept-Ranges')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.ticket).toBe(TICKET);
    expect(calls[0]?.now).toEqual(clock.now());
    expect(calls[0]?.traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});
