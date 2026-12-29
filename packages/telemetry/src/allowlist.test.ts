import { SpanStatusCode } from '@opentelemetry/api';
import { LoggerProvider, SimpleLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { RecordingLogExporter, RecordingSpanExporter } from './recording-exporters.ts';
import { AllowlistLogRecordProcessor, AllowlistSpanProcessor, redactMcpTicketPath, sanitizeAttributes, sanitizeUrl } from './allowlist.ts';
import { ALLOWED_ATTRIBUTES, ATTRIBUTES } from './attributes.ts';
import { SPAN_NAMES } from './span-names.ts';

const SECRET = 'secret-0a1b2c3d';
const CONTENT = "Meeting about Maria's dismissal";

describe('sanitizeUrl', () => {
  it.each([
    ['https://api.local/tasks?token=abc#top', 'https://api.local/tasks'],
    ['/tasks/42?q=meeting+dismissal', '/tasks/42'],
    ['/tasks/42#comments', '/tasks/42'],
    ['https://maria:password@api.local/tasks?x=1', 'https://api.local/tasks'],
    ['https://api.local/tasks', 'https://api.local/tasks'],
    ['https://api.local/a@b', 'https://api.local/a@b'],
  ])('transforms %s into %s', (input, expected) => {
    expect(sanitizeUrl(input)).toBe(expected);
  });
});

const TICKET = 'Tk3_ticket-secreto-0123456789abcdefghijk';

describe('[telemetry:url-redacts-mcp-ticket] the ticket of the MCP single-use URLs never leaves the process', () => {
  it.each([
    [`/mcp/downloads/${TICKET}`, '/mcp/downloads/{ticket}'],
    [`/mcp/uploads/${TICKET}`, '/mcp/uploads/{ticket}'],
    [`/MCP/Downloads/${TICKET}`, '/MCP/Downloads/{ticket}'],
    [`/MCP//downloads/${TICKET}`, '/MCP//downloads/{ticket}'],
    [`//mcp///uploads//${TICKET}`, '//mcp///uploads//{ticket}'],
    [`http://127.0.0.1:3001/mcp/downloads/${TICKET}`, 'http://127.0.0.1:3001/mcp/downloads/{ticket}'],
    [`http://127.0.0.1:3001/mcp/uploads/${TICKET}?x=1#f`, 'http://127.0.0.1:3001/mcp/uploads/{ticket}'],
    [`/mcp/downloads/${TICKET}/extra`, '/mcp/downloads/{ticket}/extra'],
  ])('sanitizeUrl turns %s into %s', (input, expected) => {
    expect(sanitizeUrl(input)).toBe(expected);
  });

  it('the pure function keeps a query that is there (the path only) and leaves every other path as it is', () => {
    expect(redactMcpTicketPath(`/mcp/downloads/${TICKET}?q=1`)).toBe('/mcp/downloads/{ticket}?q=1');
    for (const same of [
      '/mcp',
      '/mcp/',
      '/mcp/uploads/',
      '/mcp/downloads',
      '/health/live',
      '/workspaces/019a0000-0000-7000-8000-000000001001/tasks/019a0000-0000-7000-8000-000000002001',
      '/api/mcp/other/abc',
      '/mcpx/downloads/abc',
      '/files/downloads/abc',
      'https://api.local/tasks/42',
    ]) {
      expect(redactMcpTicketPath(same)).toBe(same);
    }
  });

  it('sanitizeAttributes cleans url.path, url.full, http.target and http.url, in both prefixes', () => {
    const attributes = {
      'url.path': `/mcp/downloads/${TICKET}`,
      'url.full': `http://127.0.0.1:3001/mcp/uploads/${TICKET}?a=b`,
      'http.target': `/MCP//downloads/${TICKET}?a=b`,
      'http.url': `http://127.0.0.1:3001/mcp/downloads/${TICKET}`,
      'http.route': '/tasks/{id}',
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      'url.path': '/mcp/downloads/{ticket}',
      'url.full': 'http://127.0.0.1:3001/mcp/uploads/{ticket}',
      'http.target': '/MCP//downloads/{ticket}',
      'http.url': 'http://127.0.0.1:3001/mcp/downloads/{ticket}',
      'http.route': '/tasks/{id}',
    });
    const common = { 'url.path': '/workspaces/w1/tasks/019a0000-0000-7000-8000-000000002001' };
    sanitizeAttributes(common);
    expect(common).toEqual({ 'url.path': '/workspaces/w1/tasks/019a0000-0000-7000-8000-000000002001' });
  });

  it('the span processor leaves a span of the download request with no ticket in any attribute', () => {
    const exporter = new RecordingSpanExporter();
    const provider = new TracerProvider({ spanProcessors: [new AllowlistSpanProcessor(), new SimpleSpanProcessor({ exporter })] });
    const span = provider.getTracer('test').startSpan('GET');
    span.setAttribute('url.path', `/mcp/downloads/${TICKET}`);
    span.end();
    expect(JSON.stringify(exporter.spans.map((exported) => exported.attributes))).not.toContain(TICKET);
    expect(exporter.spans[0]?.attributes['url.path']).toBe('/mcp/downloads/{ticket}');
  });
});

describe('sanitizeAttributes', () => {
  it('keeps the allowed attributes and removes the rest', () => {
    const attributes = { workspace_id: 'w1', 'task.title': CONTENT, 'http.request.method': 'GET', password: SECRET };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ workspace_id: 'w1', 'http.request.method': 'GET' });
  });

  it('removes an allowed attribute whose value is neither a scalar nor a list of scalars', () => {
    const attributes = {
      feature: { nested: CONTENT },
      workspace_id: ['a', 'b'],
      session_id: ['a', { x: 1 }],
      'server.port': 8080,
      'search.result_scores': [0.9, 0.5],
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      workspace_id: ['a', 'b'],
      'server.port': 8080,
      'search.result_scores': [0.9, 0.5],
    });
  });

  it('strips the query string and fragment from url.full, http.url and http.target', () => {
    const attributes = {
      'url.full': `https://api.local/tasks?token=${SECRET}#x`,
      'http.url': `https://api.local/tasks?token=${SECRET}`,
      'http.target': `/tasks?token=${SECRET}`,
      'url.path': '/tasks',
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      'url.full': 'https://api.local/tasks',
      'http.url': 'https://api.local/tasks',
      'http.target': '/tasks',
      'url.path': '/tasks',
    });
  });

  it('[telemetry:allowlist] the tool name and the MCP description hash are exported; the tool arguments and result are not', () => {
    const attributes = {
      'mcp.tool.name': 'create_task',
      'mcp.tool.description_sha256': 'a'.repeat(64),
      'mcp.tool.arguments': CONTENT,
      'mcp.tool.result': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'mcp.tool.name': 'create_task', 'mcp.tool.description_sha256': 'a'.repeat(64) });
  });

  it('[telemetry:allowlist] the per-effect undo counters are exported; task titles and field values are not', () => {
    const attributes = {
      'undo.archive_count': 3,
      'undo.restore_count': 2,
      'undo.preserve_count': 1,
      'undo.conflict_count': 0,
      'undo.titles': [CONTENT],
      'undo.restored_values': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'undo.archive_count': 3, 'undo.restore_count': 2, 'undo.preserve_count': 1, 'undo.conflict_count': 0 });
  });

  it('[telemetry:undo-attributes] the undo counters for comments and containers are on the list and are exported; text and name are not', () => {
    for (const key of ['undo.comment_delete_count', 'undo.container_archive_count', 'undo.container_preserve_count']) {
      expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    }
    expect(ATTRIBUTES).toMatchObject({
      undoCommentDeleteCount: 'undo.comment_delete_count',
      undoContainerArchiveCount: 'undo.container_archive_count',
      undoContainerPreserveCount: 'undo.container_preserve_count',
    });
    const attributes = {
      'undo.comment_delete_count': 2,
      'undo.container_archive_count': 1,
      'undo.container_preserve_count': 1,
      'undo.comment_excerpts': [CONTENT],
      'undo.container_names': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'undo.comment_delete_count': 2, 'undo.container_archive_count': 1, 'undo.container_preserve_count': 1 });
  });

  it('[telemetry:span-doc-resource] the doc undo counters are on the list and are exported; doc title, ref and text are not', () => {
    for (const key of ['undo.doc_archive_count', 'undo.doc_preserve_count']) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    expect(ATTRIBUTES).toMatchObject({ undoDocArchiveCount: 'undo.doc_archive_count', undoDocPreserveCount: 'undo.doc_preserve_count' });
    const attributes = {
      'undo.doc_archive_count': 1,
      'undo.doc_preserve_count': 2,
      'undo.doc_titles': [CONTENT],
      'undo.doc_refs': CONTENT,
      'mcp.resource.text': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'undo.doc_archive_count': 1, 'undo.doc_preserve_count': 2 });
  });

  it('[telemetry:allowlist] the reminder firing counters are exported; reminder title, ref and time are not', () => {
    const attributes = {
      'reminder.sent_count': 4,
      'reminder.recovered_count': 1,
      'reminder.skipped_count': 2,
      'reminder.failed_count': 0,
      'reminder.task_title': CONTENT,
      'reminder.task_ref': 'TASK-12',
      'reminder.fire_at': '2026-11-15T12:00:00.000Z',
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'reminder.sent_count': 4, 'reminder.recovered_count': 1, 'reminder.skipped_count': 2, 'reminder.failed_count': 0 });
  });

  it('[telemetry:span-attachments] the id, size, served type, upload result and cleanup counters are exported; S3 name, key and message are not', () => {
    for (const key of ['file.id', 'file.size_bytes', 'file.mime_type', 'file.upload_outcome', 'file.cleanup_removed_count', 'file.cleanup_failed_count']) {
      expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    }
    expect(SPAN_NAMES).toMatchObject({
      fileUpload: 'file.upload',
      fileOpen: 'file.open',
      fileDiscard: 'file.discard',
      fileCleanup: 'file.cleanup',
      attachmentList: 'attachment.list',
      attachmentAdd: 'attachment.add',
      attachmentRemove: 'attachment.remove',
    });
    const attributes = {
      'file.id': '0b7d6a3e-6a52-4c53-9d1b-0d6f2e1f9a11',
      'file.size_bytes': 2048,
      'file.mime_type': 'image/png',
      'file.upload_outcome': 'completed',
      'file.cleanup_removed_count': 3,
      'file.cleanup_failed_count': 1,
      'file.name': CONTENT,
      'file.storage_key': 'ws/file',
      'file.s3_message': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      'file.id': '0b7d6a3e-6a52-4c53-9d1b-0d6f2e1f9a11',
      'file.size_bytes': 2048,
      'file.mime_type': 'image/png',
      'file.upload_outcome': 'completed',
      'file.cleanup_removed_count': 3,
      'file.cleanup_failed_count': 1,
    });
  });

  it('[telemetry:indexing-attributes] the indexing result and counters are exported; item title, text, hash and ref are not', () => {
    const attributes = {
      'index.outcome': 'published',
      'index.chunk_count': 3,
      'index.reused_count': 1,
      'index.embedded_count': 2,
      'index.stale_count': 5,
      'index.item_title': CONTENT,
      'index.chunk_text': CONTENT,
      'index.embedded_text_hash': 'a'.repeat(64),
      'index.item_ref': 'TASK-12',
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'index.outcome': 'published', 'index.chunk_count': 3, 'index.reused_count': 1, 'index.embedded_count': 2, 'index.stale_count': 5 });
    for (const key of ['index.outcome', 'index.chunk_count', 'index.reused_count', 'index.embedded_count', 'index.stale_count']) {
      expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    }
    expect(Object.values(SPAN_NAMES)).toEqual(expect.arrayContaining(['index.publish', 'index.sweep']));
  });

  it('[telemetry:link-and-graph-attributes] the extraction and graph result and counters are exported; ref, title, text and wikilink target are not', () => {
    const allowed = {
      'link.outcome': 'published',
      'link.extracted_count': 4,
      'link.removed_count': 1,
      'link.stale_count': 7,
      'graph.depth': 2,
      'graph.node_count': 12,
      'graph.dropped_count': 3,
    };
    const attributes = {
      ...allowed,
      'link.target_ref': 'TASK-12',
      'link.wikilink_target': CONTENT,
      'link.source_text': CONTENT,
      'graph.center_ref': 'DOC-3',
      'graph.node_title': CONTENT,
      'graph.excerpt': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual(allowed);
    for (const key of Object.keys(allowed)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    expect(Object.values(SPAN_NAMES)).toEqual(expect.arrayContaining(['link.extract', 'link.sweep', 'graph.expand']));
  });

  it('[telemetry:import-spans] the six spans and the import counters are exported; vault, path, title, tag, content and link are not', () => {
    const allowed = {
      'import.outcome': 'imported',
      'import.note_count': 8,
      'import.failed_count': 2,
      'import.retried_count': 2,
      'import.link_resolved_count': 3,
    };
    const attributes = {
      ...allowed,
      'import.vault': CONTENT,
      'import.path': CONTENT,
      'import.title': CONTENT,
      'import.tags': [CONTENT],
      'import.raw_content': CONTENT,
      'import.link_target': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual(allowed);
    for (const key of Object.keys(allowed)) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    expect(SPAN_NAMES).toMatchObject({
      importBegin: 'import.begin',
      importRecordNote: 'import.record_note',
      importFinish: 'import.finish',
      importRetryRequest: 'import.retry_request',
      importRetryRun: 'import.retry_run',
      importRead: 'import.read',
    });
  });

  it('[telemetry:extraction-attributes] the extraction outcome and counters are exported; file name, extracted text and error message are not', () => {
    const keys = ['extract.outcome', 'extract.page_count', 'extract.char_count', 'extract.chunk_count', 'extract.file_count'];
    for (const key of keys) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    expect(SPAN_NAMES).toMatchObject({ extractRun: 'extract.run', extractFile: 'extract.file' });
    const attributes = {
      'extract.outcome': 'text',
      'extract.page_count': 12,
      'extract.char_count': 34000,
      'extract.chunk_count': 15,
      'extract.file_count': 5,
      'extract.file_name': 'contract-secret.pdf',
      'extract.text': CONTENT,
      'extract.error_message': CONTENT,
      'file.name': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'extract.outcome': 'text', 'extract.page_count': 12, 'extract.char_count': 34000, 'extract.chunk_count': 15, 'extract.file_count': 5 });
    expect(Object.values(ATTRIBUTES).filter((name) => name.startsWith('extract.'))).toEqual(keys);
  });

  it('the provider, type, result and AI budget counters are exported; model, text and call cost are not', () => {
    const attributes = {
      'ai.provider': 'anthropic',
      'ai.provider_kind': 'cloud',
      'ai.outcome': 'reserved',
      'ai.reclaimed_count': 1,
      'ai.result_count': 3,
      'ai.model': 'model-x',
      'ai.cost_micros': 1200,
      'ai.prompt': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      'ai.provider': 'anthropic',
      'ai.provider_kind': 'cloud',
      'ai.outcome': 'reserved',
      'ai.reclaimed_count': 1,
      'ai.result_count': 3,
    });
  });

  it('the backup operation, state and error code are exported; path, endpoint and message are not', () => {
    const attributes = {
      'backup.operation': 'backup',
      'backup.status': 'failed',
      'backup.error_code': 'pg_dump_failed',
      'backup.path': CONTENT,
      'backup.s3_endpoint': CONTENT,
      'backup.error_message': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'backup.operation': 'backup', 'backup.status': 'failed', 'backup.error_code': 'pg_dump_failed' });
  });

  it('[ops:allowed-telemetry] the backup trigger and destination type are exported; folder path, endpoint and secret are not', () => {
    const attributes = {
      'backup.trigger': 'pre_migration',
      'backup.destination_kind': 's3',
      'backup.folder': CONTENT,
      'backup.master_key': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'backup.trigger': 'pre_migration', 'backup.destination_kind': 's3' });
  });

  it('removes a URL attribute that is not text, because it cannot be cleaned', () => {
    const attributes = { 'url.full': 42 };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({});
  });

  it('accepts missing attributes and does nothing', () => {
    expect(() => {
      sanitizeAttributes(undefined);
    }).not.toThrow();
  });
});

describe('AllowlistSpanProcessor', () => {
  it('[telemetry:allowlist] an attribute outside the list is dropped from the exported span, events and links', async () => {
    const recorder = new RecordingSpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new AllowlistSpanProcessor(), new SimpleSpanProcessor({ exporter: recorder })],
    });
    const tracer = provider.getTracer('test');
    const linked = tracer.startSpan('linked');
    linked.end();

    const span = tracer.startSpan('task.read', {
      attributes: { workspace_id: 'w1', 'task.title': CONTENT },
      links: [{ context: linked.spanContext(), attributes: { feature: 'tasks', 'link.note': CONTENT } }],
    });
    span.addEvent('loaded', { 'http.response.status_code': 200, contentValue: CONTENT });
    span.addEvent('no-attributes');
    span.setAttribute('auth.token', SECRET);
    span.end();
    await provider.forceFlush();

    const exported = recorder.spans.find((candidate) => candidate.name === 'task.read');
    expect(exported?.attributes).toEqual({ workspace_id: 'w1' });
    expect(exported?.events.map((event) => [event.name, event.attributes])).toEqual([
      ['loaded', { 'http.response.status_code': 200 }],
      ['no-attributes', undefined],
    ]);
    expect(exported?.links.map((link) => link.attributes)).toEqual([{ feature: 'tasks' }]);
    expect(JSON.stringify(exported?.attributes)).not.toContain(SECRET);
    await provider.shutdown();
  });

  it('[telemetry:allowlist] the exported exception carries only its type, with no message or stack, and the status comes without a message', async () => {
    const recorder = new RecordingSpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new AllowlistSpanProcessor(), new SimpleSpanProcessor({ exporter: recorder })],
    });
    const span = provider.getTracer('test').startSpan('task.create');
    span.recordException(new TypeError(`failed with ${SECRET}`));
    span.setStatus({ code: SpanStatusCode.ERROR, message: `error with ${SECRET}` });
    span.end();
    await provider.forceFlush();

    const [exported] = recorder.spans;
    expect(exported?.events).toHaveLength(1);
    expect(exported?.events[0]?.name).toBe('exception');
    expect(exported?.events[0]?.attributes).toEqual({ 'exception.type': 'TypeError' });
    expect(exported?.status).toEqual({ code: SpanStatusCode.ERROR });
    expect(JSON.stringify(exported?.events)).not.toContain(SECRET);
    await provider.shutdown();
  });

  it('keeps the exception type when the span records it as exception.type', async () => {
    const recorder = new RecordingSpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new AllowlistSpanProcessor(), new SimpleSpanProcessor({ exporter: recorder })],
    });
    const span = provider.getTracer('test').startSpan('task.create');
    span.recordException({ name: 'ConflictError' });
    span.end();
    await provider.forceFlush();

    expect(recorder.spans[0]?.events[0]?.attributes).toEqual({ 'exception.type': 'ConflictError' });
    await provider.shutdown();
  });

  it('shuts the processor down without error', async () => {
    const processor = new AllowlistSpanProcessor();
    await expect(processor.forceFlush()).resolves.toBeUndefined();
    await expect(processor.shutdown()).resolves.toBeUndefined();
  });
});

describe('AllowlistLogRecordProcessor', () => {
  it('[telemetry:allowlist] an attribute outside the list is dropped from the exported log', async () => {
    const recorder = new RecordingLogExporter();
    const provider = new LoggerProvider({
      processors: [new AllowlistLogRecordProcessor(), new SimpleLogRecordProcessor({ exporter: recorder })],
    });
    provider.getLogger('test').emit({
      body: 'task created',
      attributes: { workspace_id: 'w1', title: CONTENT, token: SECRET },
    });
    await provider.forceFlush();

    expect(recorder.records).toHaveLength(1);
    expect(recorder.records[0]?.attributes).toEqual({ workspace_id: 'w1' });
    expect(recorder.records[0]?.body).toBe('task created');
    await provider.shutdown();
  });

  it('shuts the processor down without error', async () => {
    const processor = new AllowlistLogRecordProcessor();
    await expect(processor.forceFlush()).resolves.toBeUndefined();
    await expect(processor.shutdown()).resolves.toBeUndefined();
  });

  it('[telemetry:hybrid-search-attributes] the hybrid search spans and the two new attributes pass through the list; term, title and excerpt are not', () => {
    expect(SPAN_NAMES).toMatchObject({ searchHybrid: 'search.hybrid', searchSemantic: 'search.semantic' });
    expect(ATTRIBUTES).toMatchObject({ searchDegraded: 'search.degraded', searchCandidateCount: 'search.candidate_count' });
    for (const key of ['search.degraded', 'search.candidate_count', 'search.result_count', 'search.result_refs', 'search.result_layers']) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    const attributes = {
      'search.degraded': true,
      'search.candidate_count': 12,
      'search.result_layers': ['lexical', 'semantic'],
      'search.query': CONTENT,
      'search.q': CONTENT,
      'search.result_titles': [CONTENT],
      'search.snippet': CONTENT,
      'search.vector': [0.1, 0.2],
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ 'search.degraded': true, 'search.candidate_count': 12, 'search.result_layers': ['lexical', 'semantic'] });
  });

  it('[telemetry:golden-spans] the three golden set spans and the enum and count attributes are exported; question, answer, note, title and query are not', () => {
    expect(SPAN_NAMES).toMatchObject({ goldenList: 'golden.list', goldenDecide: 'golden.decide', evalRecord: 'eval.record' });
    expect(Object.values(SPAN_NAMES).filter((name) => name.startsWith('golden.') || name.startsWith('eval.'))).toEqual(['golden.list', 'golden.decide', 'eval.record']);
    const keys = ['golden.decision', 'golden.cause', 'golden.result_count'];
    expect(Object.values(ATTRIBUTES).filter((name) => name.startsWith('golden.') || name.startsWith('eval.'))).toEqual(keys);
    const allowed = { 'golden.decision': 'accept', 'golden.cause': 'ranking', 'golden.result_count': 25 };
    const attributes = {
      ...allowed,
      'golden.question': CONTENT,
      'golden.answer': CONTENT,
      'golden.note': CONTENT,
      'golden.title': CONTENT,
      'eval.query': CONTENT,
      'eval.dataset': CONTENT,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual(allowed);
  });

  it('[telemetry:chat-attributes] the chat spans and the new attributes pass through the list; question, answer, title, excerpt and query label are not', () => {
    expect(SPAN_NAMES).toMatchObject({ chatAnswer: 'chat.answer', chatTool: 'chat.tool', chatTurnStart: 'chat.turn_start', chatTurnCheck: 'chat.turn_check', chatTurnFinish: 'chat.turn_finish' });
    const keys = ['chat.outcome', 'chat.step_count', 'chat.tool_name', 'chat.result_count', 'chat.source_count', 'chat.citation_count', 'chat.unsupported_count'];
    for (const key of keys) expect(ALLOWED_ATTRIBUTES.has(key)).toBe(true);
    expect(Object.values(ATTRIBUTES).filter((name) => name.startsWith('chat.'))).toEqual(keys);
    expect(Object.values(SPAN_NAMES).filter((name) => name.startsWith('chat.'))).toHaveLength(17);
    const attributes = {
      'chat.outcome': 'done',
      'chat.step_count': 2,
      'chat.tool_name': 'search',
      'chat.result_count': 3,
      'chat.source_count': 4,
      'chat.citation_count': 2,
      'chat.unsupported_count': 1,
      'chat.question': CONTENT,
      'chat.answer': CONTENT,
      'chat.title': CONTENT,
      'chat.excerpt': CONTENT,
      'chat.tool_label': CONTENT,
      'chat.provider_key': SECRET,
      'chat.provider_url': 'https://provider.local/v1',
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({
      'chat.outcome': 'done',
      'chat.step_count': 2,
      'chat.tool_name': 'search',
      'chat.result_count': 3,
      'chat.source_count': 4,
      'chat.citation_count': 2,
      'chat.unsupported_count': 1,
    });
  });

  it('[telemetry:span-event-listener] the listener connection span exists and no event or payload attribute is exported', () => {
    expect(SPAN_NAMES.changeFeedConnect).toBe('change_feed.connect');
    const attributes = {
      workspace_id: 'none',
      session_id: 'none',
      feature: 'events',
      'change.payload': CONTENT,
      'change.workspace_id': CONTENT,
      'change.id': CONTENT,
      'events.user_id': CONTENT,
      'events.stream_count': 3,
    };
    sanitizeAttributes(attributes);
    expect(attributes).toEqual({ workspace_id: 'none', session_id: 'none', feature: 'events' });
    const names = [...ALLOWED_ATTRIBUTES].filter((name) => /^(change|change_feed|events?)\./.test(name));
    expect(names).toEqual([]);
  });
});

describe('[telemetry:oauth-redaction] OAuth secrets in a path', () => {
  it('[telemetry:oauth-redaction] the code and the state of a return address, the verifier and the tokens never come out of a path', () => {
    expect(redactMcpTicketPath('/callback?code=abc123&state=xyz&iss=http%3A%2F%2F127.0.0.1%3A8080')).toBe(
      '/callback?code={redacted}&state={redacted}&iss=http%3A%2F%2F127.0.0.1%3A8080',
    );
    expect(redactMcpTicketPath('/oauth/authorize?response_type=code&client_id=jsc_x&code_challenge=E9M&state=s1&resource=r')).toBe(
      '/oauth/authorize?response_type=code&client_id=jsc_x&code_challenge={redacted}&state={redacted}&resource=r',
    );
    expect(redactMcpTicketPath('/oauth/token?CODE=1&code_verifier=v&refresh_token=psr_x&token=psa_y#f')).toBe(
      '/oauth/token?CODE={redacted}&code_verifier={redacted}&refresh_token={redacted}&token={redacted}#f',
    );
    expect(redactMcpTicketPath('/x?postcode=1&mystate=2')).toBe('/x?postcode=1&mystate=2');
    expect(redactMcpTicketPath('/oauth/authorize')).toBe('/oauth/authorize');
  });
});
