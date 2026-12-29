import {
  BeginImportToolInput,
  BeginImportToolOutput,
  FinishImportToolInput,
  FinishImportToolOutput,
  RecordImportNoteToolInput,
  RecordImportNoteToolOutput,
} from '@physalis/contracts';
import { defineTool } from './define.ts';

const NEEDS_SCOPE = 'Write: requires the tasks:write or docs:write permission of your connection (each note\'s create_doc and create_task check their own). ';
const IDEMPOTENT = 'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

export const beginImportTool = defineTool({
  name: 'begin_import',
  title: 'Begin an Obsidian import',
  description:
    'Opens the record of an Obsidian import: vault (the vault name) and total (how many notes you found, from 0 to 5000); returns the importId. ' +
    'The flow, for each note in the vault: create_doc (or create_task) with source { system: "obsidian", account: the vault name, externalId: the note path in the vault } and tags (by name; missing ones are created); ' +
    'then record_import_note with the outcome; at the end, finish_import. The stable source prevents duplicates: a note that was already imported comes back as a duplicate (replayed), at no cost. ' +
    'Calling it again opens a new job, and that is how the import of a vault is resumed. ' +
    `${NEEDS_SCOPE}${IDEMPOTENT}`,
  readOnly: false,
  input: BeginImportToolInput,
  output: BeginImportToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.beginImport(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { importId: response.importId, replayed, trace_id: traceId };
  },
});

export const recordImportNoteTool = defineTool({
  name: 'record_import_note',
  title: 'Record an imported note',
  description:
    'Records the outcome of a note in the job opened by begin_import (importId), identified by the path in the vault (path), with title, kind (doc or task) and status. ' +
    'status "imported": give the item created (ref: its ref, DOC-n or TASK-n, or its id (UUID)); the server checks that the item is of the right type and has the source of this note (vault and path). ' +
    'status "failed": give errorCode (doc_too_large, description_too_large, invalid_frontmatter, unreadable, location_not_found, invalid_note, retry_failed or other), ' +
    'the raw note content (rawContent, up to 1 MiB) and the intended place (location: { kind: "space" | "folder" | "list", id }; a task only in a list): the server keeps both and retries ' +
    'when the person asks on screen, without you; a note over 1 MiB goes without rawContent. The fields of one status are not valid in the other: what is extra or missing is validation with the field path. ' +
    'Tags by name in tags; the [[links]] of the note that have no note in the vault go in unresolvedLinks (up to 20, target only). ' +
    'The same note recorded again: the imported one does not change (replayed), the failed one is overwritten. A job from another agent or that does not exist is not_found; a finished job is validation with the code import_finished; a job that already has 5000 notes does not accept a new note (validation with the code import_full). ' +
    `${NEEDS_SCOPE}${IDEMPOTENT}`,
  readOnly: false,
  input: RecordImportNoteToolInput,
  output: RecordImportNoteToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.recordImportNote(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return { noteId: response.noteId, status: response.status, unresolvedKept: response.unresolvedKept, replayed, trace_id: traceId };
  },
});

export const finishImportTool = defineTool({
  name: 'finish_import',
  title: 'Finish the Obsidian import',
  description:
    'Closes the job (importId) once and returns the counts: imported notes, failed notes and [[...]] links that still have no target. ' +
    'Links whose target (without |alias or #section, case-insensitive) matches the title of exactly one doc in the workspace get a target. ' +
    'Once closed, the job accepts no more notes; closing again returns the same counts. A job from another agent or that does not exist is not_found. ' +
    `${NEEDS_SCOPE}${IDEMPOTENT}`,
  readOnly: false,
  input: FinishImportToolInput,
  output: FinishImportToolOutput,
  async run(tool, { idempotencyKey, ...input }) {
    const { response, replayed } = await tool.core.finishImport(tool.ctx, input, idempotencyKey, tool.now);
    const traceId = tool.ctx.traceId;
    return {
        importId: response.importId,
        imported: response.imported,
        failed: response.failed,
        unresolvedLinks: response.unresolvedLinks,
        finishedAt: response.finishedAt,
        replayed,
        trace_id: traceId,
      };
  },
});
