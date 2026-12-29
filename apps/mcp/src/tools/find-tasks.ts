import {
  CURSOR_MAX_LENGTH,
  FindTasksToolInput,
  FindTasksToolOutput,
  type FindTasksInput,
  type FindTasksItem,
  type McpFindTasksItem,
} from '@physalis/contracts';
import { largestFitting, responseTokens } from '../budget.ts';
import { defineTool, type ToolContext } from './define.ts';

function isOverdue(task: Pick<FindTasksItem, 'dueDate' | 'statusGroup'>, today: string): boolean {
  return task.dueDate !== null && task.dueDate < today && task.statusGroup !== 'closed';
}

function fitsLimit(tool: ToolContext, today: string, total: number, items: McpFindTasksItem[], nextCursor: string | null): boolean {
  return responseTokens({ items, today, nextCursor, total, trace_id: tool.ctx.traceId }) <= tool.responseTokenLimit;
}

function shrunk(tool: ToolContext, today: string, total: number, task: McpFindTasksItem, nextCursor: string | null): McpFindTasksItem {
  const points = Array.from(task.title);
  const bare = { ...task, fields: {}, truncated: true };
  const kept = largestFitting(0, points.length, (n) => fitsLimit(tool, today, total, [{ ...bare, title: points.slice(0, n).join('') }], nextCursor));
  return { ...bare, title: points.slice(0, kept).join('') };
}

export const findTasksTool = defineTool({
  name: 'find_tasks',
  title: 'Find tasks across lists',
  description:
    'Finds tasks across all the lists the places of your connection reach, by structured filters, in one call: what is overdue, what is due this week, what is with a person, ' +
    'what changed since yesterday. All filters are optional and combine with AND; the values inside one filter are alternatives (OR). ' +
    'Filters: listIds (up to 50; a list outside the places of your connection is not_found), statusGroups (not_started, active, closed), ' +
    'assigneeActorIds (actor ids from list_actors; null inside the array means a task with no assignee), priorities (urgent, high, normal and null for no priority), ' +
    'tagIds (from list_tags), taskTypes, updatedFrom and updatedTo (ISO 8601 instants, inclusive: the last change) and ' +
    'due: { from, to, overdue, none } with from and to as inclusive dates (YYYY-MM-DD), overdue true for a due date before today and outside the closed group, ' +
    'and none true for no due date (none stands alone: with from, to or overdue it is validation). ' +
    'You never send the date: today is the one of the person who created your connection, in their time zone, and it comes back in the response as today: use it to explain "overdue" and to work out weeks (due.from and due.to). ' +
    'By default the closed group is left out (includeClosed true brings it back; statusGroups, when given, decides alone) and the subtasks are included (topLevelOnly true leaves them out). ' +
    'With no filter at all you get the open tasks of your reach. ' +
    'sort: due (default: due date ascending, no due date last, then priority), priority (urgent first), updated (last change, newest first) or created (creation, newest first). ' +
    'Each task carries the same summary as list_tasks (subtasks { total, closed }, checklist { total, closed } and tags), plus listId, listPath (Space › Folder › … › List, names only, with every folder level), statusName and assigneeName. ' +
    'No description in the results: use get_item to read a task. total counts all the tasks with the filters, across the pages. ' +
    'It only sees what the places of your connection reach ("Local only" spaces, and anything outside your places, never show up); archived and deleted tasks are left out. ' +
    'Custom field filters are not available here (fields belong to a list): use list_tasks with its advanced filter for those, and search for text. ' +
    'It cuts the response at the size limit and paginates by cursor: when nextCursor is not null, repeat the call with it as cursor and the same filters and sort (another one is validation on cursor: start again without it). ' +
    'Each task carries overdue: true when its due date is before today and it is outside the closed group. ' +
    'A task that alone goes over the size limit comes with truncated true (custom fields left out, title shortened: use get_item for the rest). ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: FindTasksToolInput,
  output: FindTasksToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const { today } = await core.readAgentSessionView(ctx, tool.now);
    const request: FindTasksInput = { ...args, today };
    const page = await core.findTasks(ctx, request);
    const marked = (items: readonly FindTasksItem[]): McpFindTasksItem[] => items.map((item) => ({ ...item, truncated: false, overdue: isOverdue(item, today) }));
    const all = marked(page.items);
    const count = largestFitting(Math.min(1, all.length), all.length, (n) =>
      n === all.length ? fitsLimit(tool, today, page.total, all, page.nextCursor) : fitsLimit(tool, today, page.total, all.slice(0, n), 'x'.repeat(CURSOR_MAX_LENGTH)),
    );
    const final = count === all.length ? page : await core.findTasks(ctx, { ...request, limit: count });
    const fittedPage = marked(final.items);
    const items =
      fittedPage.length === 1 && !fitsLimit(tool, today, final.total, fittedPage, final.nextCursor)
        ? fittedPage.map((only) => shrunk(tool, today, final.total, only, final.nextCursor))
        : fittedPage;
    return { items, today, nextCursor: final.nextCursor, total: final.total, trace_id: ctx.traceId };
  },
});
