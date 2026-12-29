import {
  CURSOR_MAX_LENGTH,
  GetTaskActivityToolInput,
  GetTaskActivityToolOutput,
  ListCommentsToolInput,
  ListCommentsToolOutput,
  ListDocsToolInput,
  ListDocsToolOutput,
  MCP_DOC_RESOURCE_PREFIX,
  MCP_ACTIVITY_VALUE_MAX,
  DocRef,
  TaskRef,
  type ListTaskActivityOutput,
  type McpActivityDetail,
  type McpComment,
  type DocInState,
  type McpDocListItem,
} from '@physalis/contracts';
import { DomainFailure } from '@physalis/core';
import { largestFitting } from '../budget.ts';
import { clipEntry, type ActivityDraft } from './activity-values.ts';
import { fitsLimit, pageFromCore } from './collection.ts';
import { defineTool } from './define.ts';
import { readVisibleTask } from './task-access.ts';

export const listDocsTool = defineTool({
  name: 'list_docs',
  title: 'List the docs',
  description:
    'Lists the docs the places of your connection reach, from the most recent to the oldest, each with id, ref (DOC-7), title, location (space, folder or list), the last change and the address of the resource app://doc/DOC-7 that holds the text (read it through the resource: the list does not return the text). ' +
    'location (kind and id, from list_hierarchy) keeps only the docs that live directly in that space, folder or list; without it, all the docs the places of your connection reach. ' +
    'state picks which docs: active (the default), archived (in "Archived", with archivedAt: restore_doc brings one back) or trash (in the "Trash", with deletedAt and daysLeft before the permanent deletion: restore_doc_from_trash brings one back); the resource only reads an active doc. ' +
    'order picks the order: recent (the default, the last change first) or manual (the order of the sidebar, only with a location and state active; otherwise validation on order): the one to read before move_doc, since moving docs does not skip nor repeat a doc across its pages. To put a doc at the start of a place, send afterDocId = the first doc of order manual (if it is the doc itself, it is already at the start). ' +
    'A location outside the places of your connection, archived or in a "Local only" space is not_found, like one that does not exist; docs outside your reach never show up, and the page is never short because of them. ' +
    'It paginates by cursor (limit per page, up to 100; when nextCursor is not null, repeat the call with it as cursor; a cursor holds only for the same state, location and order) and cuts the response at the size limit. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListDocsToolInput,
  output: ListDocsToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const { location, state, order } = args;
    const place =
      location === undefined
        ? {}
        : location.kind === 'space'
          ? { spaceId: location.id }
          : location.kind === 'folder'
            ? { folderId: location.id }
            : { listId: location.id };
    const query = { ...place, cursor: args.cursor, limit: args.limit };
    const toItem = (doc: DocInState): McpDocListItem => ({
      id: doc.id,
      ref: doc.ref,
      title: doc.title,
      location: doc.location,
      updatedAt: doc.updatedAt,
      resource: `${MCP_DOC_RESOURCE_PREFIX}${doc.ref}`,
      ...(state === 'archived' && doc.archivedAt !== null ? { archivedAt: doc.archivedAt } : {}),
      ...(state === 'trash' && doc.deletedAt !== null ? { deletedAt: doc.deletedAt } : {}),
      ...(state === 'trash' && doc.daysLeft !== null ? { daysLeft: doc.daysLeft } : {}),
    });
    const read = async (limit: number) => {
      const page =
        state === 'active' && order === 'recent'
          ? await core.listDocs(ctx, { ...query, limit })
          : await core.listDocsInState(ctx, { ...query, limit }, state, order);
      return { items: page.items.map((doc) => toItem({ archivedAt: null, deletedAt: null, daysLeft: null, ...doc })), nextCursor: page.nextCursor };
    };
    return pageFromCore(tool, await read(args.limit), read, (items, nextCursor) => ({ items, nextCursor, trace_id: ctx.traceId }));
  },
});

export const listCommentsTool = defineTool({
  name: 'list_comments',
  title: 'List the comments of a task',
  description:
    'Lists all the comments of a task by its id (UUID) or its ref (TASK-12), from the oldest to the newest, each with id, author (id, name and kind), the whole text in Markdown (bodyMd), the creation and the last edit (editedAt, null if never edited). ' +
    'get_item only carries the latest 5 comments cut at 500 characters. ' +
    'It paginates by cursor (limit per page, up to 100; when nextCursor is not null, repeat the call with it as cursor) and cuts the response at the size limit: what does not fit goes to the next page. ' +
    'A single comment bigger than the size limit comes cut, with truncated true, and the next page continues after it. ' +
    'An archived or deleted task, one outside the places of your connection or in a "Local only" space is not_found. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListCommentsToolInput,
  output: ListCommentsToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const task = await readVisibleTask(tool, args.ref);
    const query = { cursor: args.cursor, limit: args.limit };
    const toComment = (comment: { id: McpComment['id']; author: McpComment['author']; bodyMd: string; createdAt: string; editedAt: string | null }): McpComment => ({
      id: comment.id,
      author: comment.author,
      bodyMd: comment.bodyMd,
      truncated: false,
      createdAt: comment.createdAt,
      editedAt: comment.editedAt,
    });
    const render = (items: McpComment[], nextCursor: string | null) => ({ items, nextCursor, trace_id: ctx.traceId });
    const page = await core.listComments(ctx, task.id, query);
    const items = page.items.map(toComment);
    const [first] = items;
    if (first !== undefined && !fitsLimit(tool, render([first], 'x'.repeat(CURSOR_MAX_LENGTH)))) {
      const points = Array.from(first.bodyMd);
      const kept = largestFitting(0, points.length, (n) =>
        fitsLimit(tool, render([{ ...first, bodyMd: points.slice(0, n).join(''), truncated: true }], 'x'.repeat(CURSOR_MAX_LENGTH))),
      );
      const only = await core.listComments(ctx, task.id, { ...query, limit: 1 });
      return render([{ ...first, bodyMd: points.slice(0, kept).join(''), truncated: true }], only.nextCursor);
    }
    return pageFromCore(
      tool,
      { items, nextCursor: page.nextCursor },
      async (limit) => {
        const cut = await core.listComments(ctx, task.id, { ...query, limit });
        return { items: cut.items.map(toComment), nextCursor: cut.nextCursor };
      },
      render,
    );
  },
});

export const getTaskActivityTool = defineTool({
  name: 'get_task_activity',
  title: 'Read the history of a task',
  description:
    'Reads the history of a task by its id (UUID) or its ref (TASK-12), structured and with no ready-made sentence: each entry has at (when), actor (id, name and kind), ' +
    'operation (the name stored for the write, such as create_task, update_task, add_tag or set_field_value), changes (a list of { field, from, to, fromLength, toLength } with the values the history keeps, null meaning empty), ' +
    'detail (what an operation beyond the task fields touched, or null: kind tag { tagId, name }, checklist { checklistId, title, text, previousTitle, previousText, done }, field { fieldId, name, type, from, to }, ' +
    'recurrence { recurrence }, occurrence { ref, dueDate }, link { relation, ref } (ref is a task TASK-n or a doc DOC-n) and attachment { attachmentId, name }) and sessionId (the work period of the agent that wrote it, null for the person). ' +
    `Each text of the changes and of the detail comes cut at ${String(MCP_ACTIVITY_VALUE_MAX)} characters (less if the size limit asks for it): then truncated is true and fromLength and toLength give the original length of the text. ` +
    'The ref of a link is null when the other end (a task, or a doc linked with link_doc) is outside the places of your connection, in a "Local only" space or, for a doc, archived or in the trash, as get_item leaves such a link out. ' +
    'Order: from the oldest entry to the newest. It paginates by cursor (limit per page, up to 100; when nextCursor is not null, repeat the call with it as cursor) and cuts the response at the size limit. ' +
    'An archived or deleted task, one outside the places of your connection or in a "Local only" space is not_found. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetTaskActivityToolInput,
  output: GetTaskActivityToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const task = await readVisibleTask(tool, args.ref);
    const reach = new Map<string, Promise<boolean>>();
    const reachable = (ref: string): Promise<boolean> => {
      let verdict = reach.get(ref);
      if (verdict === undefined) {
        verdict = core.getTask(ctx, ref).then(
          () => true,
          (error: unknown) => {
            if (error instanceof DomainFailure) return false;
            throw error;
          },
        );
        reach.set(ref, verdict);
      }
      return verdict;
    };
    const docReach = new Map<string, Promise<boolean>>();
    const docReachable = (ref: string): Promise<boolean> => {
      let verdict = docReach.get(ref);
      if (verdict === undefined) {
        verdict = core.getDoc(ctx, ref).then(
          () => true,
          (error: unknown) => {
            if (error instanceof DomainFailure) return false;
            throw error;
          },
        );
        docReach.set(ref, verdict);
      }
      return verdict;
    };
    const linkRef = async (ref: string): Promise<TaskRef | DocRef | null> => {
      const task = TaskRef.safeParse(ref);
      if (task.success) return (await reachable(task.data)) ? task.data : null;
      const doc = DocRef.safeParse(ref);
      return doc.success && (await docReachable(doc.data)) ? doc.data : null;
    };
    const toDraft = async (entry: ListTaskActivityOutput['items'][number]): Promise<ActivityDraft> => {
      const { detail } = entry;
      const resolved: McpActivityDetail | null = detail !== null && detail.kind === 'link' ? { kind: 'link', relation: detail.relation, ref: await linkRef(detail.ref) } : detail;
      return { at: entry.createdAt, actor: entry.actor, operation: entry.operation, changes: entry.changes, detail: resolved, sessionId: entry.session === null ? null : entry.session.id };
    };
    const draftsOf = (page: ListTaskActivityOutput) => Promise.all(page.items.map(toDraft));
    const query = { cursor: args.cursor, limit: args.limit };
    const renderAt = (cap: number) => (items: ActivityDraft[], nextCursor: string | null) => {
      const entries = items.map((item) => clipEntry(item, cap));
      return { items: entries, nextCursor, trace_id: ctx.traceId };
    };
    const render = renderAt(MCP_ACTIVITY_VALUE_MAX);
    const page = await core.listTaskActivity(ctx, task.id, query);
    const items = await draftsOf(page);
    const [first] = items;
    if (first !== undefined && !fitsLimit(tool, render([first], 'x'.repeat(CURSOR_MAX_LENGTH)))) {
      const cap = largestFitting(0, MCP_ACTIVITY_VALUE_MAX, (candidate) => fitsLimit(tool, renderAt(candidate)([first], 'x'.repeat(CURSOR_MAX_LENGTH))));
      const only = await core.listTaskActivity(ctx, task.id, { ...query, limit: 1 });
      return renderAt(cap)([first], only.nextCursor);
    }
    return pageFromCore(
      tool,
      { items, nextCursor: page.nextCursor },
      async (limit) => {
        const cut = await core.listTaskActivity(ctx, task.id, { ...query, limit });
        return { items: await draftsOf(cut), nextCursor: cut.nextCursor };
      },
      render,
    );
  },
});
