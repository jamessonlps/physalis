import {
  CURSOR_MAX_LENGTH,
  GOLDEN_PAGE_LIMIT_DEFAULT,
  GOLDEN_PAGE_LIMIT_MAX,
  GoldenCandidateId,
  GoldenReviewState,
  type ListGoldenReviewInput,
} from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';
import { ListGoldenReviewOutputSchema, GoldenDecisionInputSchema, GoldenDecisionResponseSchema } from './schemas.ts';

const TAGS = ['Golden set'];

const CandidateParams = WorkspaceParam.extend({ candidateId: GoldenCandidateId });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = { ...READ_ERRORS, 409: ERROR_RESPONSES.idempotencyConflict, 413: ERROR_RESPONSES.payloadTooLarge, 415: ERROR_RESPONSES.unsupportedMediaType } as const;

export const listGoldenReviewRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/golden-review',
  tags: TAGS,
  summary: 'A page of the golden set review queue',
  description:
    'The answers the person rated badly in the chat, newest to oldest, with the question, the answer (citations and claims without a source), the reason and the rating note, ' +
    'the cause suggested by the reason (`suggestedCause`) and the current one (`cause`). `state` filters; the `nextCursor` is only valid for the same filter (another one returns 422 `cursor_query_mismatch` on `cursor`). ' +
    '`pendingCount` counts the person\'s pending ones. A candidate from a deleted conversation is left out.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      state: GoldenReviewState.optional().describe('Only the candidates in this state.'),
      cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(GOLDEN_PAGE_LIMIT_MAX)
        .optional()
        .describe(`Items per page, from 1 to ${String(GOLDEN_PAGE_LIMIT_MAX)} (default ${String(GOLDEN_PAGE_LIMIT_DEFAULT)}).`),
    }),
  },
  responses: {
    200: { description: 'The queue page and the count of pending ones.', content: { 'application/json': { schema: ListGoldenReviewOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const decideGoldenCandidateRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/golden-review/{candidateId}/decision',
  tags: TAGS,
  summary: 'Accept or reject a queue candidate',
  description:
    '`accept` marks the candidate as accepted, with the corrected cause (`cause`) or the one it already had; `reject` rejects it and keeps the cause. The note is optional on both (1 to 1000 characters, trimmed). ' +
    'Only a pending candidate is decided: an already decided one returns 422 `candidate_decided` on `candidateId`. Nothing goes to the activity. ' +
    'Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`.',
  security: SESSION_SECURITY,
  request: {
    params: CandidateParams,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: GoldenDecisionInputSchema } } },
  },
  responses: {
    200: {
      description: 'The candidate as it ended up; with `Idempotency-Replayed: true` on a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: GoldenDecisionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function listGoldenReviewHandler(deps: AppDeps): RouteHandler<typeof listGoldenReviewRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { state, cursor, limit } = c.req.valid('query');
    const input: ListGoldenReviewInput = {
      ...(state === undefined ? {} : { state }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listGoldenReview(ctx, input), 200);
  };
}

export function decideGoldenCandidateHandler(deps: AppDeps): RouteHandler<typeof decideGoldenCandidateRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, candidateId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.decideGoldenCandidate(ctx, candidateId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
