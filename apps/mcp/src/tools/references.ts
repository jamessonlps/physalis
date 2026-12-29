import { ListReferencesToolInput, ListReferencesToolOutput } from '@physalis/contracts';
import { pageFromCore } from './collection.ts';
import { defineTool } from './define.ts';

export const listReferencesTool = defineTool({
  name: 'list_references',
  title: 'List what a task or a doc references',
  description:
    'Lists the references of a task or a doc (ref: its ref, TASK-12 or DOC-7, or its id (UUID)): the other tasks and docs tied to it, one entry per other item, each with item (kind task: id, ref, title, listId, statusId, statusGroup; kind doc: id, ref, title, location), ' +
    'origins (why it is there, in this order: linked, an explicit link made with link_doc or by the person; mentions, the item writes the ref of the other in its text; mentioned_by, the text of the other writes the ref of this item) and linkId (the explicit link, for unlink_doc; null when the reference is only a mention). ' +
    'Links between two tasks (blocks, blocked_by and related) are not references: get_item has them in links. ' +
    'kind keeps only the references whose other end is a task or a doc. The order is: the linked ones first, then the most recently changed, then by id. total counts every reference within your reach, not only the page. ' +
    'Only what the places of your connection reach shows: an other end outside the places of your connection, in a "Local only" space, archived or deleted never shows up, does not count in total and never makes a page short. ' +
    'It paginates by cursor (limit per page, up to 100, 50 by default): when nextCursor is not null, repeat the call with it as cursor to get the next page (the cursor holds only for the same item and kind), and the response is cut at the size limit. ' +
    'A task or a doc outside the places of your connection, archived or deleted is not_found: with a ref the resource is the one of the prefix; with an id that matches none, it is `task`. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListReferencesToolInput,
  output: ListReferencesToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const query = { ...(args.kind === undefined ? {} : { kind: args.kind }), ...(args.cursor === undefined ? {} : { cursor: args.cursor }) };
    const read = (limit: number) => core.listItemReferences(ctx, args.ref, { ...query, limit });
    const first = await read(args.limit);
    return pageFromCore(tool, first, read, (items, nextCursor) => ({ itemId: first.itemId, items, total: first.total, nextCursor, trace_id: ctx.traceId }));
  },
});
