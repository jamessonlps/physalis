import {
  ArchiveDocToolInput,
  ArchiveDocToolOutput,
  DeleteDocToolInput,
  DeleteDocToolOutput,
  RestoreDocFromTrashToolInput,
  RestoreDocFromTrashToolOutput,
  RestoreDocToolInput,
  RestoreDocToolOutput,
  type AgentDocLifecycleResponse,
} from '@physalis/contracts';
import { defineTool } from './define.ts';

const LIFECYCLE_RULES =
  'The doc (ref) comes by its id (UUID) or its ref (DOC-12), active, archived or in the trash, as list_docs (with state) or search returned it; no expected revision is needed, and the doc revision goes up by 1. ' +
  'Write: requires the docs:archive permission of your connection (see get_session). ' +
  'The doc location must be inside one of the places of your connection: outside them it is not_found, as if it did not exist; in a "Local only" space it is forbidden, and nothing is written. ' +
  'The person sees the result in "Archived" (archived docs) and in the "Trash" (deleted docs, kept for 30 days); they can undo your work period. ' +
  'There is no tool to delete a doc for good: only the person does that, in the "Trash". ' +
  'Takes an idempotency key: repeating the same request with the same key returns the stored response, with no new effect.';

function done(tool: { readonly ctx: { readonly traceId: string } }, { response, replayed }: { readonly response: AgentDocLifecycleResponse; readonly replayed: boolean }) {
  const traceId = tool.ctx.traceId;
  return { ...response, replayed, trace_id: traceId };
}

export const archiveDocTool = defineTool({
  name: 'archive_doc',
  title: 'Archive a doc',
  description:
    'Archives an active doc: it leaves the docs, the search and the readings (get_item and the resource give not_found) and goes to "Archived", with its text intact; restore_doc brings it back. ' +
    'An already archived doc is validation doc_archived; a doc in the trash is not_found. ' +
    LIFECYCLE_RULES,
  readOnly: false,
  input: ArchiveDocToolInput,
  output: ArchiveDocToolOutput,
  async run(tool, { idempotencyKey, ref }) {
    return done(tool, await tool.core.agentArchiveDoc(tool.ctx, ref, idempotencyKey, tool.now));
  },
});

export const deleteDocTool = defineTool({
  name: 'delete_doc',
  title: 'Send a doc to the trash',
  description:
    'Sends a doc (active or archived) to the "Trash" for 30 days: it leaves every reading, and after the 30 days it is deleted for good; restore_doc_from_trash brings it back (archived, if it was archived). ' +
    'A doc already in the trash is not_found. ' +
    LIFECYCLE_RULES,
  readOnly: false,
  input: DeleteDocToolInput,
  output: DeleteDocToolOutput,
  async run(tool, { idempotencyKey, ref }) {
    return done(tool, await tool.core.agentDeleteDoc(tool.ctx, ref, idempotencyKey, tool.now));
  },
});

export const restoreDocTool = defineTool({
  name: 'restore_doc',
  title: 'Restore an archived doc',
  description:
    'Brings an archived doc back from "Archived" to the docs, with its text intact (list_docs with state archived finds them). ' +
    'A doc that is not archived is validation not_archived; one whose space, folder or list is archived is validation location_archived; a doc in the trash is not_found (use restore_doc_from_trash). ' +
    LIFECYCLE_RULES,
  readOnly: false,
  input: RestoreDocToolInput,
  output: RestoreDocToolOutput,
  async run(tool, { idempotencyKey, ref }) {
    return done(tool, await tool.core.agentRestoreDoc(tool.ctx, ref, idempotencyKey, tool.now));
  },
});

export const restoreDocFromTrashTool = defineTool({
  name: 'restore_doc_from_trash',
  title: 'Restore a doc from the trash',
  description:
    'Brings a doc back from the "Trash" (list_docs with state trash finds them, with the days left): it comes back active, or archived if it was archived when deleted. ' +
    'A doc out of the trash, or past the 30 days, is validation not_in_trash; one whose space, folder or list is archived is validation location_archived. ' +
    LIFECYCLE_RULES,
  readOnly: false,
  input: RestoreDocFromTrashToolInput,
  output: RestoreDocFromTrashToolOutput,
  async run(tool, { idempotencyKey, ref }) {
    return done(tool, await tool.core.agentRestoreDocFromTrash(tool.ctx, ref, idempotencyKey, tool.now));
  },
});
