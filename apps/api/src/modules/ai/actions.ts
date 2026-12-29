import { AiOutputError, loadAppActions, type AiRuntime, type AppAction, type AppActionBase, type AppModelChoice } from '@physalis/ai';
import { conflict, ListId, type AiDescriptionPreview, type AiFilterPreview, type AiSubtasksPreview } from '@physalis/contracts';
import { DomainFailure, finishDescription, finishFilter, finishSubtasks, listBasis, taskBasis } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { randomUUID } from 'node:crypto';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { AiActionFailure, aiFailureOf } from '../../platform/http/errors.ts';
import { AiDescriptionPreviewSchema, AiFilterBodySchema, AiFilterPreviewSchema, AiSubtasksPreviewSchema, AiTaskBodySchema } from './schemas.ts';
import { ERROR_RESPONSES, executionContext, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['AI'];

const TaskParam = WorkspaceParam.extend({ task: z.string().min(1).max(100).describe('The id (UUID) or the ref (TASK-12) of the task.') });
const ListParam = WorkspaceParam.extend({ listId: ListId });

const CLIENT_CLOSED = { description: 'The client closed the connection before the end: the model call stopped, the reservation was returned and nothing was written. No body.' } as const;

const ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.aiConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  499: CLIENT_CLOSED,
  500: ERROR_RESPONSES.internal,
  502: ERROR_RESPONSES.aiFailed,
} as const;

const PREVIEW_NOTE =
  'It is a preview: the server reads the context, calls the model within the daily budget and returns the result without writing anything (only the day\'s spending is recorded). ' +
  'That is why it does not require `Idempotency-Key`. The person accepts on the screen, and the write goes through the routes that already exist. Only the person calls (an agent gets 403). ' +
  'A space marked local-only uses the local model; without one, 409 `ai_policy_local_only` and the model is not called. ' +
  'The model is the one chosen in the workspace (`PUT /workspaces/{workspaceId}/ai/app-models`) or, without it, the one from the server environment (`AI_APP_MODEL` and `AI_APP_LOCAL_MODEL`), ' +
  'with the provider key registered in the workspace or the one from the environment; without a model (or without a readable key), 502 `ai_failed` with `aiFailure: not_configured`. The API does not repeat the call.';

export const aiDescriptionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/ai/description',
  tags: TAGS,
  summary: 'Preview of the task description written by the Brain',
  description:
    `${PREVIEW_NOTE} Returns the new Markdown (1 to 8,000 characters) and what the model read (\`basis\`). Accepts the task id or ref; a deleted task, an archived one or ` +
    'one from another workspace returns 404. Whoever accepts writes with the task `PATCH` and the revision.',
  security: SESSION_SECURITY,
  request: { params: TaskParam, body: { required: true, content: { 'application/json': { schema: AiTaskBodySchema } } } },
  responses: { 200: { description: 'The description preview.', content: { 'application/json': { schema: AiDescriptionPreviewSchema } } }, ...ERRORS },
});

export const aiSubtasksRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/tasks/{task}/ai/subtasks',
  tags: TAGS,
  summary: 'Preview of the subtasks suggested by the Brain',
  description:
    `${PREVIEW_NOTE} Returns up to 8 titles, with no repeats among them or with the existing subtasks; \`titles: []\` means "nothing new" and is not an error. ` +
    'A task that is already a subtask returns 422 `task_is_subtask` (one level only). No subtask is born here: whoever accepts creates each one with `POST /tasks` and `parentTaskId`.',
  security: SESSION_SECURITY,
  request: { params: TaskParam, body: { required: true, content: { 'application/json': { schema: AiTaskBodySchema } } } },
  responses: { 200: { description: 'The subtasks preview.', content: { 'application/json': { schema: AiSubtasksPreviewSchema } } }, ...ERRORS },
});

export const aiFilterRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/lists/{listId}/ai/filter',
  tags: TAGS,
  summary: 'Preview of the list filter built by the Brain from a sentence',
  description:
    `${PREVIEW_NOTE} The body brings the sentence (1 to 300 characters, trimmed) and \`today\`, today's date in the profile time zone (the API does not decide the time zone). ` +
    'The filter comes back in the list filter format, only with fields, statuses, people, tags and options that exist in the list; `filter: null` means "did not understand" and is not an error. ' +
    'An archived list, a nonexistent one or one from another workspace returns 404.',
  security: SESSION_SECURITY,
  request: { params: ListParam, body: { required: true, content: { 'application/json': { schema: AiFilterBodySchema } } } },
  responses: { 200: { description: 'The filter preview.', content: { 'application/json': { schema: AiFilterPreviewSchema } } }, ...ERRORS },
});

async function requestRuntime(deps: AppDeps, ctx: AppActionBase['context']): Promise<AiRuntime> {
  return deps.ai.runtimeFor(await deps.core.loadAiConfig(ctx));
}

async function chooseModel(runtime: AiRuntime, localOnly: boolean): Promise<AppModelChoice> {
  const { selectAppModel } = await loadAppActions();
  const selected = selectAppModel(runtime, { localOnly });
  if (selected.ok) return selected.choice;
  if (selected.reason === 'ai_policy_local_only') throw new DomainFailure(conflict('ai_policy_local_only'));
  throw new AiActionFailure('not_configured');
}

function actionBase(deps: AppDeps, runtime: AiRuntime, c: Context<AppEnv>, context: AppActionBase['context'], choice: AppModelChoice, spaceId: string): AppActionBase {
  return { runtime, budget: deps.core, context, choice, spaceId, language: c.get('user').locale, signal: c.req.raw.signal, now: () => deps.clock.now() };
}

async function logged<T>(deps: AppDeps, c: Context<AppEnv>, action: AppAction, choice: AppModelChoice, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const failure = aiFailureOf(error);
    if (failure !== null) deps.logger.warn({ trace_id: c.get('traceId'), action, provider: choice.provider, ai_failure: failure }, 'AI action without a result');
    throw error;
  }
}

export function aiDescriptionHandler(deps: AppDeps): RouteHandler<typeof aiDescriptionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const context = await deps.core.getTaskAiContext(ctx, task, 'description');
    const runtime = await requestRuntime(deps, ctx);
    const choice = await chooseModel(runtime, context.localOnly);
    const preview = await logged(deps, c, 'description', choice, async (): Promise<AiDescriptionPreview> => {
      const { runDescription } = await loadAppActions();
      const result = await runDescription(actionBase(deps, runtime, c, ctx, choice, context.spaceId), context);
      const markdown = finishDescription(result.output.markdown);
      if (markdown === null) throw new AiOutputError();
      return { markdown, basis: taskBasis(context), provider: result.provider, model: result.model };
    });
    return c.json(preview, 200);
  };
}

export function aiSubtasksHandler(deps: AppDeps): RouteHandler<typeof aiSubtasksRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, task } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const context = await deps.core.getTaskAiContext(ctx, task, 'subtasks');
    const runtime = await requestRuntime(deps, ctx);
    const choice = await chooseModel(runtime, context.localOnly);
    const preview = await logged(deps, c, 'subtasks', choice, async (): Promise<AiSubtasksPreview> => {
      const { runSubtasks } = await loadAppActions();
      const result = await runSubtasks(actionBase(deps, runtime, c, ctx, choice, context.spaceId), context);
      return { titles: finishSubtasks(result.output.titles, context.subtasks), basis: taskBasis(context), provider: result.provider, model: result.model };
    });
    return c.json(preview, 200);
  };
}

export function aiFilterHandler(deps: AppDeps): RouteHandler<typeof aiFilterRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, listId } = c.req.valid('param');
    const input = c.req.valid('json');
    const ctx = await executionContext(deps, c, workspaceId);
    const context = await deps.core.getListAiContext(ctx, listId);
    const runtime = await requestRuntime(deps, ctx);
    const choice = await chooseModel(runtime, context.localOnly);
    const preview = await logged(deps, c, 'filter', choice, async (): Promise<AiFilterPreview> => {
      const { runFilter } = await loadAppActions();
      const result = await runFilter(actionBase(deps, runtime, c, ctx, choice, context.spaceId), context, input);
      return { filter: finishFilter(result.output.filter, context, randomUUID), basis: listBasis(context), provider: result.provider, model: result.model };
    });
    return c.json(preview, 200);
  };
}
