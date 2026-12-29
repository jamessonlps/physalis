import { DOC_REF_PATTERN, MCP_DOC_RESOURCE_PREFIX, type DocOutput, type ErrorBody, type ConnectionAuth } from '@physalis/contracts';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { isSpanContextValid, SpanStatusCode } from '@opentelemetry/api';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type ReadResourceResult,
} from '@modelcontextprotocol/sdk/types.js';
import { estimateTokens, largestFitting } from './budget.ts';
import type { McpDeps } from './deps.ts';
import { errorLogFields, toolErrorOf } from './errors.ts';

export const RESOURCE_NOT_FOUND = -32002;

const MIME_TYPE = 'text/markdown';
const OFFSET_PARAM = 'offset';
const OFFSET_PATTERN = /^[0-9]+$/;

export const DOC_RESOURCE_TEMPLATE = {
  uriTemplate: `${MCP_DOC_RESOURCE_PREFIX}{ref}`,
  name: 'doc',
  title: 'Workspace doc',
  description:
    'The Markdown projection of a doc, by ref (app://doc/DOC-12). Read with the token only. A long doc comes cut at the ' +
    'size limit, with the instruction to continue at app://doc/DOC-12?offset=<characters>. A doc outside the places of your connection, archived or deleted is not_found.',
  mimeType: MIME_TYPE,
} as const;

export class InvalidResourceRequest extends Error {
  override readonly name = 'InvalidResourceRequest';
}

function invalid(message: string): InvalidResourceRequest {
  return new InvalidResourceRequest(message);
}

export function parseDocResourceUri(uri: string): { readonly ref: string; readonly offset: number | null } {
  if (!uri.startsWith(MCP_DOC_RESOURCE_PREFIX)) throw invalid('URI outside the app://doc/{ref} template.');
  const rest = uri.slice(MCP_DOC_RESOURCE_PREFIX.length);
  const split = rest.indexOf('?');
  const ref = split === -1 ? rest : rest.slice(0, split);
  if (!DOC_REF_PATTERN.test(ref)) throw invalid('Invalid doc ref: use app://doc/DOC-12.');
  if (split === -1) return { ref, offset: null };
  const query = new URLSearchParams(rest.slice(split + 1));
  const offset = query.get(OFFSET_PARAM);
  if (query.size !== 1 || offset === null || !OFFSET_PATTERN.test(offset) || !Number.isSafeInteger(Number(offset))) {
    throw invalid('Use only the offset parameter, an integer: app://doc/DOC-12?offset=0.');
  }
  return { ref, offset: Number(offset) };
}

const PLACE_LABEL = { space: 'space', folder: 'folder', list: 'list' } as const;

function docHeader(doc: DocOutput): string[] {
  const lines = [
    `# ${doc.ref} · ${doc.title.replace(/\s+/g, ' ').trim()}`,
    `- Revision: ${String(doc.revision)} · Updated: ${doc.updatedAt}`,
    `- Location: ${PLACE_LABEL[doc.location.kind]} \`${doc.location.id}\``,
  ];
  if (doc.agentEditors.length > 0) {
    lines.push('- Warning: an agent is editing this doc right now; the text below may not include its pending operations.');
  }
  return lines;
}

export function endWithoutSplitting(text: string, start: number, end: number): number {
  if (end >= text.length) return text.length;
  const last = text.charCodeAt(end - 1);
  if (last < 0xd800 || last > 0xdbff) return end;
  return end - 1 > start ? end - 1 : end + 1;
}

export function renderDocResource(doc: DocOutput, offset: number, responseTokenLimit: number): string {
  const projection = doc.contentMd;
  const remaining = projection.length - offset;
  const render = (count: number): string => {
    const end = endWithoutSplitting(projection, offset, offset + count);
    const lines = [...docHeader(doc), `- Text: characters ${String(offset)}–${String(end)} of ${String(projection.length)}`, ''];
    const excerpt = projection.slice(offset, end);
    lines.push(projection.length === 0 ? '_Doc with no text._' : excerpt === '' ? '_End of text._' : excerpt);
    if (end < projection.length) {
      lines.push('', `Text cut at the size limit. To continue, read \`${MCP_DOC_RESOURCE_PREFIX}${doc.ref}?${OFFSET_PARAM}=${String(end)}\`.`);
    }
    return lines.join('\n');
  };
  const count = largestFitting(Math.min(1, remaining), remaining, (n) => estimateTokens(render(n).length) <= responseTokenLimit);
  return render(count);
}

export interface ResourceHandlersOptions {
  readonly deps: McpDeps;
  readonly auth: ConnectionAuth;
  readonly traceId: string;
}

function readError(body: ErrorBody): McpError {
  const code = body.code === 'not_found' ? RESOURCE_NOT_FOUND : body.code === 'internal' ? ErrorCode.InternalError : ErrorCode.InvalidParams;
  return new McpError(code, body.message, { error: body });
}

export function registerResourceHandlers(mcp: McpServer, { deps, auth, traceId }: ResourceHandlersOptions): void {
  const server = mcp.server;
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({ resourceTemplates: [DOC_RESOURCE_TEMPLATE] }));
  server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [] }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request): Promise<ReadResourceResult> => {
    const attributes = {
      [ATTRIBUTES.workspaceId]: auth.workspaceId,
      [ATTRIBUTES.sessionId]: NO_SESSION,
      [ATTRIBUTES.feature]: 'mcp',
    };
    const outcome = await withSpan(SPAN_NAMES.mcpResourceRead, attributes, async (span): Promise<ReadResourceResult | McpError> => {
      const spanContext = span.spanContext();
      const callTraceId = isSpanContextValid(spanContext) ? spanContext.traceId : traceId;
      try {
        const { ref, offset } = parseDocResourceUri(request.params.uri);
        const ctx = { workspaceId: auth.workspaceId, actorId: auth.actorId, tokenId: auth.connectionId, traceId: callTraceId };
        const doc = await deps.core.getDoc(ctx, ref);
        const start = offset ?? 0;
        if (start > doc.contentMd.length) throw invalid('The offset goes past the end of the doc text.');
        return {
          contents: [{ uri: request.params.uri, mimeType: MIME_TYPE, text: renderDocResource(doc, start, deps.responseTokenLimit) }],
        };
      } catch (error) {
        if (error instanceof InvalidResourceRequest) {
          span.setAttribute(ATTRIBUTES.errorType, 'validation');
          return readError({ code: 'validation', message: error.message, traceId: callTraceId });
        }
        const { body, unexpected } = toolErrorOf(error, callTraceId);
        span.setAttribute(ATTRIBUTES.errorType, body.code);
        if (unexpected) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          deps.logger.error({ trace_id: callTraceId, resource: 'doc', ...errorLogFields(error) }, 'unexpected error reading an MCP resource');
        }
        return readError(body);
      }
    });
    if (outcome instanceof McpError) throw outcome;
    return outcome;
  });
}
