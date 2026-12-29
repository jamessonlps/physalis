import { SearchToolInput, SearchToolOutput, type SearchInput, type SearchPage } from '@physalis/contracts';
import { largestFitting } from '../budget.ts';
import { fitsLimit } from './collection.ts';
import { defineTool } from './define.ts';

const CURSOR_ESTIMATE = 'c'.repeat(320);

export const searchTool = defineTool({
  name: 'search',
  title: 'Search tasks and docs',
  description:
    'Hybrid search in the workspace: by keywords (accepts quotes, OR and -term) and by meaning, and finds tasks and docs; ' +
    'an exact ref (TASK-12, DOC-3) comes first. Each item carries kind (task or doc), the ref, the title, where it lives, matched (the layers that found it) and, ' +
    'when there is one, a Markdown-free excerpt (snippet: a list of parts, each { text, match }; match true marks the parts that match the query). ' +
    'Optional filters: listIds (tasks in those lists and docs that live in them), statusGroups (tasks only; drops the docs), updatedFrom and updatedTo (period of the last change) and kinds. ' +
    'If degraded is true, semantic search was unavailable and the results came from keywords only (layers says which layers were used). ' +
    'Use get_item to read a whole task and read the text of a doc at the resource app://doc/<its ref> (app://doc/DOC-3). ' +
    'It only sees what the places of your connection reach (outside it, and "Local only" spaces, nothing shows up); archived and deleted items are left out. ' +
    'It paginates by cursor: when nextCursor is not null, repeat the call with it as cursor and the same filters; if the semantic layer drops or comes back between pages, the cursor goes stale and you start over. ' +
    'It cuts the response at the size limit. Read: always allowed inside the places of your connection.',
  readOnly: true,
  input: SearchToolInput,
  output: SearchToolOutput,
  async run(tool, args) {
    const { core, ctx } = tool;
    const request: SearchInput = {
      q: args.q,
      limit: args.limit,
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(args.listIds === undefined ? {} : { listIds: args.listIds }),
      ...(args.statusGroups === undefined ? {} : { statusGroups: args.statusGroups }),
      ...(args.updatedFrom === undefined ? {} : { updatedFrom: args.updatedFrom }),
      ...(args.updatedTo === undefined ? {} : { updatedTo: args.updatedTo }),
      ...(args.kinds === undefined ? {} : { kinds: args.kinds }),
    };
    const render = (page: SearchPage) => ({ items: page.items, nextCursor: page.nextCursor, degraded: page.degraded, layers: page.layers, trace_id: ctx.traceId });
    const page = await core.search(ctx, request);
    const count = largestFitting(Math.min(1, page.items.length), page.items.length, (n) =>
      fitsLimit(tool, render({ ...page, items: page.items.slice(0, n), nextCursor: n < page.items.length ? CURSOR_ESTIMATE : page.nextCursor })),
    );
    if (count === page.items.length) return render(page);
    return render(await core.search(ctx, { ...request, limit: count }));
  },
});
