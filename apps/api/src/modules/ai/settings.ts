import {
  AiCredentialProvider,
  AiProviderId,
  SpaceId,
  validation,
  type AiBudgetDay,
  type AiProviderInfo,
  type ValidationIssue,
} from '@physalis/contracts';
import type { AiProviderEntry } from '@physalis/ai';
import { DomainFailure } from '@physalis/core';
import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import {
  AiAppModelSlotsSchema,
  AiCredentialOutputSchema,
  ListAiPoliciesOutputSchema,
  ListAiProvidersOutputSchema,
  SetAiAppModelsBodySchema,
  SetBrainAbilityBodySchema,
  SetBrainAbilityResponseSchema,
  SetAiCredentialBodySchema,
  SetSpaceAiPolicyBodySchema,
  SpaceAiPolicySchema,
} from './schemas.ts';
import { ErrorResponseSchema } from '../../platform/http/schemas.ts';
import {
  ERROR_RESPONSES,
  executionContext,
  IdempotencyHeader,
  ReplayedHeader,
  SESSION_SECURITY,
  WorkspaceParam,
} from '../../platform/http/route-kit.ts';

const TAGS = ['AI'];

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
} as const;

const SECRETS_UNAVAILABLE_RESPONSE = {
  description:
    'The secrets key (`SECRETS_KEY`) is not configured on the server: `code` is `unavailable` and `details.issues[0].code` is `secrets_unavailable`. ' +
    'Nothing was written; removing a key still works.',
  content: { 'application/json': { schema: ErrorResponseSchema } },
} as const;

export const listAiProvidersRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/ai/providers',
  tags: TAGS,
  summary: 'AI providers and the daily budget',
  description:
    'The server providers with the workspace configuration applied, with the catalog models, the state (`unavailable` is `missing_key` or `missing_url` when ' +
    'the key or the address is missing in the workspace and in the environment, `unreadable_key` when the key registered in the workspace cannot be read; null when available), ' +
    'the key of each real provider in `credential` (only the state, the origin `workspace` or `environment` and the registration date; null on the fake ones) and today\'s budget in dollar micros. ' +
    'The day is the one in the time zone of the workspace owner and `resetsAt` is when it rolls over; with no usage today, the budget brings zeros and the environment ceiling. It also brings the server mode (`fake` only accepts ' +
    'the fake models), whether the secrets key is configured (without it, registering gives 503) and the models of the AI actions with the origin: `workspace` (chosen in the interface), ' +
    '`environment` (`AI_APP_MODEL` and `AI_APP_LOCAL_MODEL`) or, in the cloud only, `default` (the catalog default: the first offered model of the first available cloud provider, ' +
    'such as Claude Haiku 5.5 with the Claude key). A stored model that the catalog retired or blocked counts as absent. Retired and blocked models (such as Claude Opus 5.5) do not appear. ' +
    'Ceilings and call limit come only from the environment: ' +
    'this route never returns a key, an address or any part of them, and makes no network call.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The providers and today\'s budget.', content: { 'application/json': { schema: ListAiProvidersOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const listAiPoliciesRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/ai/policies',
  tags: TAGS,
  summary: 'AI privacy policy of the spaces',
  description:
    'The non-archived spaces, by position and id, with the policy: `allowed` or `local_only`. The content of a `local_only` space does not go to cloud providers ' +
    'nor does it appear to external agents through the MCP.',
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam },
  responses: {
    200: { description: 'The policy of each space.', content: { 'application/json': { schema: ListAiPoliciesOutputSchema } } },
    ...READ_ERRORS,
  },
});

export const setSpaceAiPolicyRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/spaces/{spaceId}/ai-policy',
  tags: TAGS,
  summary: 'Change the AI policy of a space',
  description:
    'Only the person changes it (an agent gets 403). Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`; ' +
    'with a different request, 409 with `details.reason: idempotency`. Writes the `set_space_ai_policy` activity with the before and after; a value equal to the current one writes no activity. ' +
    'An archived space, one that does not exist or one from another workspace returns 404.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam.extend({ spaceId: SpaceId }),
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetSpaceAiPolicyBodySchema } } },
  },
  responses: {
    200: {
      description: 'The space with the policy as it ended up; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: SpaceAiPolicySchema } },
    },
    ...WRITE_ERRORS,
  },
});

const CredentialParam = WorkspaceParam.extend({ provider: AiProviderId });

export const setAiCredentialRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/ai/providers/{provider}/credential',
  tags: TAGS,
  summary: 'Register the key of an AI provider (or the Ollama address)',
  description:
    'Only the person registers (an agent gets 403). The key (no spaces, up to 512 characters; `invalid_key`) or, for `ollama`, the `http` or `https` address (up to 2048; `invalid_url`) is ' +
    'encrypted in the database with the secrets key and takes effect on the next call, in place of the environment one. A fake provider returns 422 `provider_without_credential`. The response, the `set_ai_credential` ' +
    'activity, the idempotency record and the logs never carry the value. Requires `Idempotency-Key`: the same key with the same request returns the stored response, with ' +
    '`Idempotency-Replayed: true`; with a different request, 409. Without the secrets key on the server, 503.',
  security: SESSION_SECURITY,
  request: {
    params: CredentialParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetAiCredentialBodySchema } } },
  },
  responses: {
    200: {
      description: 'The key state as it ended up (origin `workspace`); with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: AiCredentialOutputSchema } },
    },
    ...WRITE_ERRORS,
    503: SECRETS_UNAVAILABLE_RESPONSE,
  },
});

export const removeAiCredentialRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/ai/providers/{provider}/credential',
  tags: TAGS,
  summary: 'Remove the key of an AI provider registered in the workspace',
  description:
    'Only the person removes (an agent gets 403); works without the secrets key. The provider goes back to the environment key, if any, or becomes `missing`. Removing what does not exist ' +
    'answers 200 with no activity; the removal writes `remove_ai_credential`. Requires `Idempotency-Key`, like the registration.',
  security: SESSION_SECURITY,
  request: { params: CredentialParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The key state after the removal; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: AiCredentialOutputSchema } },
    },
    ...READ_ERRORS,
    409: ERROR_RESPONSES.idempotencyConflict,
    413: ERROR_RESPONSES.payloadTooLarge,
  },
});

export const setAiAppModelsRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/ai/app-models',
  tags: TAGS,
  summary: 'Choose the models of the AI actions',
  description:
    'Only the person chooses (an agent gets 403). `cloud` and `local` are a chat model from the catalog, from a cloud provider and a local one respectively, in the server mode ' +
    '(`fake` only accepts the fake ones); null goes back to the environment model and, without it, in the cloud, to the catalog default. Anything else (an unknown model, a retired one or a ' +
    'blocked one, such as Claude Opus 5.5), 422 `model_not_available` on the usage path. It is also the chat default. Writes the ' +
    '`set_ai_app_models` activity with the before and after; equal to the current one writes nothing. Requires `Idempotency-Key`, like the key registration.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetAiAppModelsBodySchema } } },
  },
  responses: {
    200: {
      description: 'The two models with the origin; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: AiAppModelSlotsSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const setBrainAbilityRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/ai/brain-abilities',
  tags: TAGS,
  summary: 'Turn on or off a group of what the Brain can do',
  description:
    'Only the person (an agent gets 403). `group` is one of the five groups of writes of the Brain in the chat (`edit_tasks`, `attach_files`, `edit_docs`, ' +
    '`archive_docs` and `structure`) and `enabled` turns it on or off. A group turned off makes the Brain refuse its writes in the chat ' +
    '(the tool answers that it is turned off in Settings › AI), without stopping the person\'s undo of what it already did. A different value writes ' +
    'the `set_brain_ability` activity and bumps the revision of the AI settings; the same value writes nothing. Without a row, every group is on. ' +
    'The current groups come in `brainAbilities` of `GET /workspaces/{workspaceId}/ai/providers`. Requires `Idempotency-Key`.',
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    headers: IdempotencyHeader,
    body: { required: true, content: { 'application/json': { schema: SetBrainAbilityBodySchema } } },
  },
  responses: {
    200: {
      description: 'The five groups after the write; with `Idempotency-Replayed: true` when the request is a replay.',
      headers: ReplayedHeader.partial(),
      content: { 'application/json': { schema: SetBrainAbilityResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

function budgetOf(entry: AiProviderEntry, maxInFlight: number, usage: Awaited<ReturnType<AppDeps['core']['getAiUsage']>>): AiBudgetDay {
  const row = usage.budgets.find((budget) => budget.provider === entry.id);
  if (row !== undefined) {
    return {
      day: row.day,
      limitMicros: row.limitMicros,
      spentMicros: row.spentMicros,
      reservedMicros: row.reservedMicros,
      calls: row.calls,
      inFlight: row.inFlight,
      maxInFlight: row.maxInFlight,
      resetsAt: usage.resetsAt,
    };
  }
  return { day: usage.day, limitMicros: entry.limitMicros, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight, resetsAt: usage.resetsAt };
}

export function listAiProvidersHandler(deps: AppDeps): RouteHandler<typeof listAiProvidersRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const config = await deps.core.loadAiConfig(ctx);
    const runtime = deps.ai.runtimeFor(config);
    const described = deps.ai.describe(config);
    const usage = await deps.core.getAiUsage(ctx, { now: deps.clock.now() });
    const locale = c.get('user').locale;
    const providers = runtime.providers.map((entry): AiProviderInfo => {
      const credentialProvider = AiCredentialProvider.safeParse(entry.id);
      return {
        id: entry.id,
        name: entry.name,
        kind: entry.kind,
        unavailable: entry.unavailable,
        credential: credentialProvider.success ? described.credentials[credentialProvider.data] : null,
        models: entry.models.map(({ id, name, description, purpose }) => ({ id, name, description: description[locale], purpose })),
        budget: budgetOf(entry, runtime.limits.maxInFlight, usage),
      };
    });
    return c.json({ providers, mode: described.mode, secretsKey: described.secretsKey, appModels: described.appModels, brainAbilities: config.brainAbilities }, 200);
  };
}

export function listAiPoliciesHandler(deps: AppDeps): RouteHandler<typeof listAiPoliciesRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    return c.json(await deps.core.getAiPolicies(ctx), 200);
  };
}

export function setSpaceAiPolicyHandler(deps: AppDeps): RouteHandler<typeof setSpaceAiPolicyRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, spaceId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setSpaceAiPolicy(ctx, spaceId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

export function setAiCredentialHandler(deps: AppDeps): RouteHandler<typeof setAiCredentialRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, provider } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setAiCredential(ctx, provider, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json({ provider: response.provider, credential: deps.ai.credentialInfo(response.provider, response.setAt) }, 200);
  };
}

export function removeAiCredentialHandler(deps: AppDeps): RouteHandler<typeof removeAiCredentialRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, provider } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.removeAiCredential(ctx, provider, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json({ provider: response.provider, credential: deps.ai.credentialInfo(response.provider, response.setAt) }, 200);
  };
}

export function setAiAppModelsHandler(deps: AppDeps): RouteHandler<typeof setAiAppModelsRoute, AppEnv> {
  return async (c) => {
    const { workspaceId } = c.req.valid('param');
    const body = c.req.valid('json');
    const issues: ValidationIssue[] = [];
    if (body.cloud !== null && !deps.ai.appModelAvailable('cloud', body.cloud)) issues.push({ path: ['body', 'cloud'], code: 'model_not_available' });
    if (body.local !== null && !deps.ai.appModelAvailable('local', body.local)) issues.push({ path: ['body', 'local'], code: 'model_not_available' });
    if (issues.length > 0) throw new DomainFailure(validation(issues));
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.setAiAppModels(ctx, body, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    const config = await deps.core.loadAiConfig(ctx);
    return c.json(deps.ai.appModelSlots({ ...config, appModels: response }), 200);
  };
}

export function setBrainAbilityHandler(deps: AppDeps): RouteHandler<typeof setBrainAbilityRoute, AppEnv> {
  return async (c) => {
    const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
    const { response, replayed } = await deps.core.setBrainAbility(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
