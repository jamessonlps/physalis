import { CURSOR_MAX_LENGTH, PLANS_PAGE_LIMIT_MAX, PlanId, PlanState, type ListPlansInput } from '@physalis/contracts';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ListPlansOutputSchema, PlanDecisionResponseSchema, PlanOutputSchema } from './schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const PlanParams = WorkspaceParam.extend({ planId: PlanId });

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const DECISION_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
} as const;

const STATES =
  'The state is the effective one: a pending plan whose validity (15 minutes after the proposal) has passed comes out as `expired`, without writing anything. ' +
  'The outcomes: `applied` (everything applied), `rejected`, `expired`, `conflict` (a task changed after the proposal; nothing applied) and `failed` (something the plan uses changed or disappeared; nothing applied).';

const DECISION_NOTE =
  'No body. A plan that was already decided comes back as it is, with `changed: false`; an expired plan records `expired` without applying anything. ' +
  'Requires the `Idempotency-Key` header: the same key returns the previous response, with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. ' +
  'Two decisions at the same time: only one changes the state.';

export const listPlansRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/plans',
  tags: ['Plans'],
  summary: 'A page of the plans proposed by agents',
  description:
    `Newest to oldest, with the operations, the snapshot of the names at proposal time and the outcome. ${STATES} ` +
    '`state` filters by the effective state; the `nextCursor` is only valid for the same filter (another one returns 422 `cursor_query_mismatch` on `cursor`). ' +
    '`pendingCount` counts the workspace\'s pending plans that are still valid.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({
      state: PlanState.optional().describe('Only the plans in this effective state.'),
      cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional().describe('The `nextCursor` of the previous page, uninterpreted.'),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(PLANS_PAGE_LIMIT_MAX)
        .optional()
        .describe(`Items per page, from 1 to ${String(PLANS_PAGE_LIMIT_MAX)} (default ${String(PLANS_PAGE_LIMIT_MAX)}).`),
    }),
  },
  responses: {
    200: { description: 'The page of plans and the count of pending ones.', content: { 'application/json': { schema: ListPlansOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const getPlanRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/plans/{planId}',
  tags: ['Plans'],
  summary: 'A plan',
  description: `The plan with its operations, the proposal names and the outcome. ${STATES} A plan that does not exist or belongs to another workspace returns 404.`,
  security: SESSION_SECURITY,
  request: { params: PlanParams },
  responses: {
    200: { description: 'The plan.', content: { 'application/json': { schema: PlanOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const approvePlanRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/plans/{planId}/approve',
  tags: ['Plans'],
  summary: 'Approve a plan',
  description:
    'Applies the pending, valid plan all or nothing, through the same services as archive, move and bulk update, with the person as the author and the agent session in the activity. ' +
    'If a task changed after the proposal, the plan becomes `conflict`; if something it uses changed (target status, archived list, deactivated field, deleted tag), `failed`; in both cases nothing is applied. ' +
    `An ended session or a revoked token does not prevent the approval. ${DECISION_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: PlanParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The plan as it ended up and whether this call changed the state; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: PlanDecisionResponseSchema } },
    },
    ...DECISION_ERRORS,
  },
});

export const rejectPlanRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/plans/{planId}/reject',
  tags: ['Plans'],
  summary: 'Reject a plan',
  description: `Rejects the pending, valid plan; nothing is applied. ${DECISION_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: PlanParams, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The plan as it ended up and whether this call changed the state; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: PlanDecisionResponseSchema } },
    },
    ...DECISION_ERRORS,
  },
});

export function listPlansHandler(deps: AppDeps): RouteHandler<typeof listPlansRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { state, cursor, limit } = c.req.valid('query');
    const input: ListPlansInput = {
      ...(state === undefined ? {} : { state }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit }),
    };
    return c.json(await deps.core.listPlans(ctx, input, deps.clock.now()), 200);
  };
}

export function getPlanHandler(deps: AppDeps): RouteHandler<typeof getPlanRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, planId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.getPlan(ctx, planId, deps.clock.now()), 200);
  };
}

export function approvePlanHandler(deps: AppDeps): RouteHandler<typeof approvePlanRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, planId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.approvePlan(ctx, planId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function rejectPlanHandler(deps: AppDeps): RouteHandler<typeof rejectPlanRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, planId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.rejectPlan(ctx, planId, c.req.valid('header')['idempotency-key'], deps.clock.now());
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
