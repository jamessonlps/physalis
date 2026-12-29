import {
  AttachFileToolInput,
  AttachFileToolOutput,
  BeginDownloadToolInput,
  BeginDownloadToolOutput,
  BeginUploadToolInput,
  BeginUploadToolOutput,
  DetachFileToolInput,
  DetachFileToolOutput,
  ReadAttachmentToolInput,
  ReadAttachmentToolOutput,
  UploadAttachmentToolInput,
  UploadAttachmentToolOutput,
  ATTACHMENT_MAX_BYTES,
  validation,
} from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { CHARS_PER_TOKEN, largestFitting } from '../budget.ts';
import { decodeMcpCursor, encodeMcpCursor } from '../cursors.ts';
import { MCP_DOWNLOADS_PREFIX, MCP_UPLOADS_PREFIX } from '../deps.ts';
import { defineTool, needsScope } from './define.ts';
import { fitsLimit } from './collection.ts';

const IDEMPOTENT =
  'Takes an idempotencyKey: repeating the same request with the same key returns the stored response, with no new effect.';

export const attachFileTool = defineTool({
  name: 'attach_file',
  title: 'Attach an existing file to a task or doc',
  description:
    'Attaches an existing available file (fileRef: its id (UUID) or its ref, `FILE-n`) already reachable in the places of your connection (or uploaded by you) to a task or a doc (ref: its id (UUID) or its ref, `TASK-n` or `DOC-n`). ' +
    `${needsScope('attachments:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: AttachFileToolInput,
  output: AttachFileToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.agentAttachFile(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const detachFileTool = defineTool({
  name: 'detach_file',
  title: 'Detach an attachment from a task or doc',
  description:
    'Detaches an active attachment by id (from get_item or attach_file) from a task or a doc (ref: its id (UUID) or its ref, `TASK-n` or `DOC-n`). ' +
    'Agent detaches leave the underlying file available (retained for 30 days) so undoing the work period can reattach it. ' +
    `${needsScope('attachments:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: DetachFileToolInput,
  output: DetachFileToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.agentDetachFile(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const uploadAttachmentTool = defineTool({
  name: 'upload_attachment',
  title: 'Upload and attach a file (up to 512 KiB)',
  description:
    'Uploads a new file inline (UTF-8 `contentText` or binary `contentBase64`, up to 512 KiB decoded) and attaches it to a task or a doc (ref: its id (UUID) or its ref, `TASK-n` or `DOC-n`). ' +
    'For local binaries or larger files (up to 25 MiB) when you have shell access, use `begin_upload` instead so curl uploads directly without seeing your Bearer token. ' +
    `${needsScope('attachments:write')}${IDEMPOTENT}`,
  readOnly: false,
  input: UploadAttachmentToolInput,
  output: UploadAttachmentToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.agentUploadAttachment(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { ...response, replayed, trace_id: traceId };
  },
});

export const beginUploadTool = defineTool({
  name: 'begin_upload',
  title: 'Start a local file upload and get a single-use URL',
  description:
    'Mints a short-lived (5 minutes), single-use local `uploadUrl` bound to your connection, the target (ref: the id (UUID) or the ref, `TASK-n` or `DOC-n`, of a task or a doc) (no work period is entered yet), ' +
    'checking the attachments:write permission and the places before the HTTP POST. At most 20 unused URLs per connection at once. ' +
    'Use it with shell access for local files up to 25 MiB: `curl -X POST --data-binary @<file> "<uploadUrl>"` (no Bearer token needed). ' +
    'The file type comes from a specific Content-Type header, else from the optional `contentType` you pass here, else from the file name extension (.pdf, .docx, .md, .csv and others); ' +
    'only add `-H "Content-Type: <type>"` when you know the exact type. ' +
    'Clients without shell access (such as Claude Desktop) must use `upload_attachment` inline (MCP limit). ' +
    'The attachment is written, in your work period, when the HTTP POST completes.',
  readOnly: false,
  input: BeginUploadToolInput,
  output: BeginUploadToolOutput,
  async run(tool, input) {
    const ticket = await tool.core.agentBeginUpload(tool.ctx, input, tool.now);
    const uploadUrl = `${tool.origin}${MCP_UPLOADS_PREFIX}/${ticket.ticket}`;
    const traceId = tool.ctx.traceId;
    return {
        uploadUrl,
        method: 'POST' as const,
        expiresAt: ticket.expiresAt,
        maxBytes: ATTACHMENT_MAX_BYTES,
        ownerRef: ticket.ownerRef,
        name: ticket.name,
        trace_id: traceId,
      };
  },
});

export const beginDownloadTool = defineTool({
  name: 'begin_download',
  title: 'Get a single-use URL to download the original bytes of a file',
  description:
    'Mints a short-lived (5 minutes), single-use local `downloadUrl` for the original bytes of a file the places of your connection reach (fileRef: its id (UUID) or its ref, `FILE-n`, as get_item lists in attachments). ' +
    'It is a read: always allowed inside the places of your connection. At most 20 unused URLs per connection at once. ' +
    'The file must be available and linked to a task or a doc within the places of your connection (or uploaded by you and not linked yet); anything else is not_found. ' +
    'With shell access, download it with `curl -fsS -o <file name> "<downloadUrl>"` (no Bearer token needed); keep the `-f`: without it, an error response is saved as the content of the file. ' +
    'The URL works once, with GET only: a HEAD request is refused (405) and does not spend it, and the file comes whole (no Range). The scope is checked again when the URL is used, so a file that stopped being reachable gives 404. ' +
    'Clients without shell access should use `read_attachment` to read the text of the file instead. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: BeginDownloadToolInput,
  output: BeginDownloadToolOutput,
  async run(tool, input) {
    const ticket = await tool.core.agentBeginDownload(tool.ctx, input, tool.now);
    return {
      downloadUrl: `${tool.origin}${MCP_DOWNLOADS_PREFIX}/${ticket.ticket}`,
      method: 'GET' as const,
      expiresAt: ticket.expiresAt,
      file: ticket.file,
      trace_id: tool.ctx.traceId,
    };
  },
});

export const readAttachmentTool = defineTool({
  name: 'read_attachment',
  title: 'Read the text of an attached file',
  description:
    'Reads the text of a file the places of your connection reach (fileRef: its id (UUID) or its ref, `FILE-n`, as get_item lists in attachments), the text the Brain already extracted from it: PDF, DOCX, plain text, Markdown and CSV. ' +
    'It never reads the file itself, so it needs no shell and works in any client. The headings of a Markdown file are part of the text; the page markers of a PDF are not. ' +
    '`extraction` says how it stands: `text` (the text comes in `text`), `pending` (not read yet: the extraction runs up to a minute after the file is attached to a task or a doc, and a file that is not linked to anything is not read; try again later), ' +
    '`empty` (the file has no text), `unsupported` (its type has no text reading), `too_large` (too large to read) or `failed` (it could not be read); with anything but `text`, `text` is empty. ' +
    '`truncated` is true when the text is not the whole file because the extraction cut it. ' +
    '`offset` and `totalLength` count code points. Long texts come in pages that fit the size limit: when nextCursor is not null, repeat the call with it as cursor to continue from where the text stopped; null means the last page. ' +
    'Images, compressed files, JSON, XML, SVG and the other types without text reading are downloaded with `begin_download` (with shell access). ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ReadAttachmentToolInput,
  output: ReadAttachmentToolOutput,
  async run(tool, { fileRef, cursor }) {
    const read = await tool.core.agentReadFileText(tool.ctx, { fileRef });
    const scope = { kind: 'attachment', fileId: read.file.id, generation: read.generation ?? 0 } as const;
    const points = Array.from(read.text);
    const total = points.length;
    const offset = cursor === undefined ? 0 : decodeMcpCursor(cursor, scope);
    if (cursor !== undefined && offset >= total) throw new DomainFailure(validation([{ path: ['cursor'], code: 'invalid_cursor' }]));
    const remaining = total - offset;
    const render = (count: number) => ({
      file: read.file,
      extraction: read.extraction,
      truncated: read.truncated,
      text: points.slice(offset, offset + count).join(''),
      offset,
      totalLength: total,
      nextCursor: offset + count < total ? encodeMcpCursor(scope, offset + count) : null,
      trace_id: tool.ctx.traceId,
    });
    const ceiling = Math.min(remaining, tool.responseTokenLimit * CHARS_PER_TOKEN);
    const count = largestFitting(Math.min(1, remaining), ceiling, (n) => fitsLimit(tool, render(n)));
    return render(count);
  },
});
