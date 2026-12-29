import { LINK_CANDIDATES_QUERY_MAX, LinkOtherKind, MENTION_CANDIDATES_PER_KIND_MAX, MentionCandidatesOutput, type MentionCandidatesInput } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const MentionCandidatesOutputSchema = MentionCandidatesOutput.extend({}).openapi('MentionCandidatesOutput');

const KindsQuery = z
  .string()
  .regex(/^(task|doc)(,(task|doc))*$/)
  .max(40)
  .describe('The kinds to search, separated by commas: `task`, `doc` or `task,doc` (default both).');

function kindsOf(text: string): LinkOtherKind[] {
  return text.split(',').map((kind) => LinkOtherKind.parse(kind));
}

export const listMentionCandidatesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/mention-candidates',
  tags: ['Search'],
  summary: 'Candidates of a mention',
  description:
    'The visible tasks and docs (neither archived nor deleted) whose title has `q`, ignoring case and accents, or whose ref is exactly `q` (`TASK-12`, `DOC-7`), ' +
    `from the most recently updated to the oldest (and id), up to \`limit\` per kind (at most ${String(MENTION_CANDIDATES_PER_KIND_MAX)}). Without \`q\`, only the most recent docs. ` +
    'For an agent, only what its token reaches, without the "Local only" spaces.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      q: z.string().max(LINK_CANDIDATES_QUERY_MAX).optional().describe('A piece of the title or the exact ref.'),
      kinds: KindsQuery.optional(),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(MENTION_CANDIDATES_PER_KIND_MAX)
        .optional()
        .describe(`How many candidates per kind, from 1 to ${String(MENTION_CANDIDATES_PER_KIND_MAX)} (default ${String(MENTION_CANDIDATES_PER_KIND_MAX)}).`),
    }),
  },
  responses: {
    200: { description: 'The candidates.', content: { 'application/json': { schema: MentionCandidatesOutputSchema } } },
    401: ERROR_RESPONSES.unauthenticated,
    403: ERROR_RESPONSES.forbidden,
    404: ERROR_RESPONSES.notFound,
    422: ERROR_RESPONSES.validation,
    500: ERROR_RESPONSES.internal,
  },
});

export function listMentionCandidatesHandler(deps: AppDeps): RouteHandler<typeof listMentionCandidatesRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    const { q, kinds, limit } = c.req.valid('query');
    const input: MentionCandidatesInput = {
      ...(q === undefined ? {} : { q }),
      ...(kinds === undefined ? {} : { kinds: kindsOf(kinds) }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listMentionCandidates(await executionContext(deps, c, workspaceId), input), 200);
  };
}
