import type { ConnectionAuth } from '@physalis/contracts';
import { ATTRIBUTES, METRIC_ATTRIBUTES, METRIC_NAMES, meter, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { isSpanContextValid, SpanStatusCode } from '@opentelemetry/api';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { McpDeps } from './deps.ts';
import { errorLogFields, toolErrorOf } from './errors.ts';
import { registerResourceHandlers } from './resources.ts';
import { errorResult, successResult } from './results.ts';
import { TOOLS } from './tools/index.ts';

const SERVER_INFO = { name: 'physalis', version: '0.0.0' } as const;

const INSTRUCTIONS =
  'Physalis: read and organize the tasks and docs of the workspace. You act through a connection the person created: it has places (the whole workspace, or some spaces, folders and lists) and write permissions. ' +
  'Reads (search, get_item, list_tasks, get_context, get_plan, get_session, list_hierarchy, list_actors, list_tags, get_list, list_docs, list_comments, get_task_activity, find_tasks, list_doc_versions, get_doc_version, read_attachment, begin_download, list_references and the resource app://doc/DOC-n) are always allowed inside the places of your connection; get_context shows what is linked to a task or a doc, and list_references what a task or a doc references (the docs linked to a task with link_doc, the refs it cites and the ones that cite it). To read a file attached to a task or a doc (the FILE-n of get_item attachments): read_attachment gives its text in pages, in any client; with shell access, begin_download gives a single-use local URL for its original bytes (curl -fsS -o <file name> "<downloadUrl>"). ' +
  'Writes need the permission of their kind and a target inside the places; there is no session to open. The permissions are tasks:write (create_task, update_task, add_comment, set_task_tags, set_task_fields, update_checklist, set_task_parent, link_tasks, unlink_tasks, link_doc, unlink_doc, set_task_recurrence, add_reminder, remove_reminder, propose_plan), ' +
  'attachments:write (attach_file, detach_file, upload_attachment, begin_upload), docs:write (create_doc, append_to_doc, edit_doc, rename_doc), docs:archive (archive_doc, restore_doc, delete_doc, restore_doc_from_trash) ' +
  'and structure:write (create_space, create_folder, create_list, rename_space, rename_folder, rename_list, move_folder, move_list, move_doc, reorder_space); the import tools need tasks:write or docs:write. ' +
  'A write without its permission is forbidden with details.scope naming the one that is missing; a target outside the places is not_found, the same as one that does not exist. Writes always take an idempotencyKey (except begin_upload, which mints a single-use local upload URL). ' +
  'Your writes are grouped in work periods: a period starts with a write and ends after 30 minutes without writing; the person sees each period and can undo it. ' +
  'The four content tools (tags, fields, checklists and parent task) take the revision you read (expectedRevision). Commenting, the attachment writes (attach_file, detach_file, upload_attachment up to 512 KiB inline, or begin_upload + POST to the returned single-use local URL up to 25 MiB) and the links of a task to a doc (link_doc and unlink_doc) do not change the task revision. append_to_doc is asynchronous: the text only appears in the doc ' +
  'after the collaboration server applies it. Every append_to_doc and edit_doc makes a version of the doc; undoing a period brings back the text written in it, except the passages the person changed afterwards. You cannot restore a version: to bring a text back, rewrite it with edit_doc. ' +
  'A doc can be archived (archive_doc) and restored from "Archived" (restore_doc), and sent to the "Trash" (delete_doc) and restored from it (restore_doc_from_trash); list_docs with state archived or trash finds them. Deleting a doc for good is only for the person. ' +
  'Moving and reordering spaces, folders, lists and docs, also between spaces, are the four move tools (move_folder, move_list, move_doc and reorder_space), never from or to a "Local only" space; list_docs with order manual reads the order of the docs of a place. Creating a space needs the whole workspace as a place. Archiving and deleting spaces, folders and lists, and moving tasks, do not exist for you. ' +
  'To move, archive or change several tasks, propose a plan (propose_plan): the person decides in "Approvals" and get_plan shows the outcome. ' +
  'To import an Obsidian vault, use begin_import, record_import_note and finish_import with create_doc and create_task (source and tags). ' +
  'To find your way, start with get_session (who you are, your connection with its permissions and places, the open work period, and today in the time zone of the person), ' +
  'then list_hierarchy for the ids of spaces, folders and lists, get_list for the statuses and fields of a list before creating a task in it, ' +
  'list_actors for the id to use in assigneeActorId and list_tags for the tags; list_docs, list_comments and get_task_activity read the docs, all the comments and the history; list_doc_versions and get_doc_version read the versions of a doc. ' +
  'To answer "what is overdue", "what is due this week", "what is with this person" or "what changed since yesterday" across lists, use find_tasks (structured filters; it returns the today it used). Wherever a task, a doc or a file is asked for, its id (UUID) or its ref (TASK-12, DOC-7, FILE-3) works. ' +
  'Every response is JSON: the text of the response is the compact JSON of its structured content, the same object in both, as described by the output schema of the tool. ' +
  'Every response carries the trace_id (trace_id on success; error.traceId on an error, which comes as { error: { code, message, details, traceId } }). ' +
  'When a response has nextCursor and it is not null, there is more: repeat the same call with it as cursor; null means the last page.';

export interface ToolServerOptions {
  readonly deps: McpDeps;
  readonly auth: ConnectionAuth;
  readonly traceId: string;
  readonly origin: string;
}

export function createToolServer({ deps, auth, traceId, origin }: ToolServerOptions): McpServer {
  const mcp = new McpServer(SERVER_INFO, { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS });
  const server = mcp.server;

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: TOOLS.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: { ...tool.inputSchema, type: 'object' as const },
      outputSchema: { ...tool.outputSchema, type: 'object' as const },
      annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const tool = TOOLS.find((candidate) => candidate.name === request.params.name);
    if (tool === undefined) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool.');
    const attributes = {
      [ATTRIBUTES.workspaceId]: auth.workspaceId,
      [ATTRIBUTES.sessionId]: NO_SESSION,
      [ATTRIBUTES.feature]: 'mcp',
      [ATTRIBUTES.mcpToolName]: tool.name,
      [ATTRIBUTES.mcpToolDescriptionSha256]: tool.descriptionSha256,
    };
    return withSpan(SPAN_NAMES.mcpToolCall, attributes, async (span) => {
      const spanContext = span.spanContext();
      const callTraceId = isSpanContextValid(spanContext) ? spanContext.traceId : traceId;
      try {
        const structured = await tool.invoke(
          {
            core: deps.core,
            ctx: { workspaceId: auth.workspaceId, actorId: auth.actorId, tokenId: auth.connectionId, traceId: callTraceId },
            now: deps.clock.now(),
            responseTokenLimit: deps.responseTokenLimit,
            origin,
          },
          request.params.arguments,
        );
        meter().add(METRIC_NAMES.mcpToolCalls, 1, { [METRIC_ATTRIBUTES.tool]: tool.name, [METRIC_ATTRIBUTES.outcome]: 'ok' });
        return successResult(structured);
      } catch (error) {
        meter().add(METRIC_NAMES.mcpToolCalls, 1, { [METRIC_ATTRIBUTES.tool]: tool.name, [METRIC_ATTRIBUTES.outcome]: 'error' });
        const { body, unexpected } = toolErrorOf(error, callTraceId);
        span.setAttribute(ATTRIBUTES.errorType, body.code);
        if (unexpected) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          deps.logger.error({ trace_id: callTraceId, tool: tool.name, ...errorLogFields(error) }, 'unexpected error in an MCP tool');
        }
        return errorResult(body);
      }
    });
  });

  registerResourceHandlers(mcp, { deps, auth, traceId });

  return mcp;
}
