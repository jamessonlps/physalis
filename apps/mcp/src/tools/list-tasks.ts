import { CURSOR_MAX_LENGTH, ListTasksToolInput, ListTasksToolOutput, type TaskSummary } from '@physalis/contracts';
import { largestFitting } from '../budget.ts';
import { fitsLimit } from './collection.ts';
import { defineTool } from './define.ts';

export const listTasksTool = defineTool({
  name: 'list_tasks',
  title: 'List the tasks of a list',
  description:
    'Lists the top-level tasks of a list (listId), by status group and position, with filters for priority, type, ' +
    'assignee, text, tags (filters.tagIds: only tasks with any of the tags) and the closed group, and manual, due-date or priority ordering. In the filters.priorities filter use ' +
    'urgent, high, normal and null for a task with no priority (the same null as create_task and update_task; none is not accepted). ' +
    'Each task carries subtasks { total, closed }, the same format as get_item, checklist { total, closed } (checked items and total, summing the task checklists) and tags (id, name and color: the ids are used by filters.tagIds). It returns the total with the filters applied. ' +
    'Advanced filter in filters.filter (optional): a group { kind: "group", id, combinator: "and" or "or", children } whose children are conditions ' +
    '{ kind: "condition", id, field, operator, value } or other groups (up to 3 group levels inside the root and 30 nodes; the id of each node is any short text). ' +
    'Fields: status and status-group (not-started, active or closed), priority, type, assignee, tag, due, start, estimate (minutes), title, blocked and field:<id of the custom field>. ' +
    'Operators: in and not-in (list of ids or values; in the nested filter an empty priority is none, unlike filters.priorities, which uses null), contains, not-contains and equals (text), ' +
    'eq, gt and lt (number), on, before and after (date YYYY-MM-DD), overdue (due before today, outside the closed group), empty and not-empty, yes and no (blocked); an operator that takes no value carries value null. ' +
    'A condition with no value and a group with no condition do not filter; the filter combines with AND with the other filters. The today argument (YYYY-MM-DD) is required with overdue: the current date of the person, in their time zone. ' +
    'The cursor is only valid for the same filter (and the same today, with overdue). ' +
    'The list statuses (id, name and group, in list order) come in every response: pass the id in statusId of create_task and ' +
    'update_task. By default the closed group is left out; filters.showClosed: true shows the completed ones. ' +
    'No description in the results: use get_item to read a task. A list outside the places of your connection is not_found; ' +
    'archived or deleted tasks are left out. It cuts the response at the size limit and paginates by cursor: when nextCursor is not null, repeat the call with it as cursor and the same arguments. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: ListTasksToolInput,
  output: ListTasksToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const page = await core.listTasks(ctx, args);
    const statuses = await core.getListStatuses(ctx, args.listId);
    const render = (items: TaskSummary[], nextCursor: string | null) => ({ items, statuses, nextCursor, total: page.total, trace_id: ctx.traceId });
    const count = largestFitting(Math.min(1, page.items.length), page.items.length, (n) =>
      fitsLimit(tool, n === page.items.length ? render(page.items, page.nextCursor) : render(page.items.slice(0, n), 'x'.repeat(CURSOR_MAX_LENGTH))),
    );
    if (count === page.items.length) return render(page.items, page.nextCursor);
    const cut = await core.listTasks(ctx, { ...args, limit: count });
    return render(cut.items, cut.nextCursor);
  },
});
