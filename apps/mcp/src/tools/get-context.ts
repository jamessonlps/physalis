import { CONTEXT_DEPTH_MAX, CONTEXT_LIMIT_MAX, CONTEXT_NODES_MAX, GetContextToolInput, GetContextToolOutput } from '@physalis/contracts';
import { largestFitting } from '../budget.ts';
import { fitsLimit } from './collection.ts';
import { defineTool } from './define.ts';

export const getContextTool = defineTool({
  name: 'get_context',
  title: 'Read the neighborhood of an item',
  description:
    'Returns what is linked to a task or a doc, starting from the item, named by its ref (TASK-12, DOC-7) or by its id (UUID): the item itself (title, status and the start of its text) and the neighbors, ' +
    'each with ref, title, the start of its text, the relation seen from where it started, the link category and the depth. ' +
    'The relations are blocks (the item blocks the neighbor), blocked_by, related, mentions (the item mentions the neighbor in its text, by ref or [[wikilink]]) and mentioned_by; ' +
    'the category is manual (made by a person), extracted (found in the text) or inferred. ' +
    `It walks by levels: depth 1 (default) returns the direct neighbors and depth 2 also their neighbors (up to ${String(CONTEXT_DEPTH_MAX)}); ` +
    `limit is per source item (default 10, up to ${String(CONTEXT_LIMIT_MAX)}) and the response has at most ${String(CONTEXT_NODES_MAX)} neighbors; relations chooses the relations to follow. ` +
    'Neighbors come in depth order and, within each source item, by relation (blocks and blocked_by, related, mentions, mentioned_by), from newest to oldest. ' +
    'It only sees what the places of your connection reach: an archived or deleted item, or one outside your reach, is not_found and never shows up as a neighbor, nor bridges to others; ' +
    'omitted says how many visible neighbors were left out by the limits. ' +
    'There is no cursor: if the response comes cut at the size limit (truncated true) or omitted is above 0, ask for less, with depth 1 and relations, or start from a neighbor. ' +
    'Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: GetContextToolInput,
  output: GetContextToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const expanded = await core.expandContext(ctx, args);
    const render = (count: number) => {
      const neighbors = expanded.neighbors.slice(0, count);
      const truncated = count < expanded.neighbors.length;
      const omitted = expanded.omitted + (expanded.neighbors.length - count);
      return { center: expanded.center, neighbors, truncated, omitted, trace_id: ctx.traceId };
    };
    const total = expanded.neighbors.length;
    const count = largestFitting(Math.min(1, total), total, (n) => fitsLimit(tool, render(n)));
    return render(count);
  },
});
