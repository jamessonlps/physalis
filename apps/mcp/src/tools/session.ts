import { GetSessionToolInput, GetSessionToolOutput } from '@physalis/contracts';
import { defineTool } from './define.ts';

export const getSessionTool = defineTool({
  name: 'get_session',
  title: 'Who you are and where you stand',
  description:
    'Tells you who you are: the workspace, your agent (id and name), your connection (id, name, the write permissions in scopes, the places with the names of each place and its ancestors as a path, and expiresAt), ' +
    'the person who created the connection (id, name and time zone; never the e-mail), the server clock (now) and today (YYYY-MM-DD) in the time zone of that person: ' +
    'use that date wherever a task needs today (the `today` argument of list_tasks, due dates), and never work it out yourself. ' +
    'Reading is always allowed inside the places; a write needs its permission (tasks:write, attachments:write, docs:write, docs:archive or structure:write) and a target inside the places. A place in a "Local only" space shows an empty path and nothing in it is reachable. ' +
    'period is your open work period (id, startedAt and lastWriteAt), or null when you have not written in the last 30 minutes: the next write opens one. ' +
    'Start here, then list_hierarchy for the ids. ' +
    'Read: always allowed.',
  readOnly: true,
  input: GetSessionToolInput,
  output: GetSessionToolOutput,
  async run(tool) {
    const { core, ctx } = tool;
    const view = await core.readAgentSessionView(ctx, tool.now);
    return { ...view, trace_id: ctx.traceId };
  },
});
