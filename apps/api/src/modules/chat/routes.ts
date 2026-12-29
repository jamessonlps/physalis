import { offeredChatModel, type AiProviderEntry, type AiRuntime } from '@physalis/ai';
import {
  CHAT_CONTEXT_OPTIONS_MAX,
  CHAT_PROPOSAL_DECIDED,
  CHAT_PROPOSAL_INDEX_OUT_OF_RANGE,
  CHAT_CONVERSATIONS_PAGE_MAX,
  ChatContextKind,
  ChatMessageId,
  ChatProposalId,
  ConversationId,
  CURSOR_MAX_LENGTH,
  validation,
  type ExecutionContext,
} from '@physalis/contracts';
import { DomainFailure, type StartChatTurnInput, type StartFirstChatTurnInput } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
  ChatAcceptProposalInputSchema,
  ChatContextOptionsOutputSchema,
  ChatConversationOutputSchema,
  ChatConversationSummarySchema,
  ChatProposalDecisionResponseSchema,
  ChatRateInputSchema,
  ChatRatingResponseSchema,
  ChatRetryInputSchema,
  ChatSendInputSchema,
  ChatStreamEventSchema,
  CreateConversationInputSchema,
  DeleteConversationResponseSchema,
  ListConversationsOutputSchema,
  RenameConversationInputSchema,
} from './schemas.ts';
import { ChatRuns, replayStream, SSE_PING_MS, startedStream, withModelName } from './stream.ts';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['Chat'];

const ConversationParam = WorkspaceParam.extend({ conversationId: ConversationId });
const MessageParam = ConversationParam.extend({ messageId: ChatMessageId });
const ProposalParam = MessageParam.extend({ proposalId: ChatProposalId });
const Cursor = z.string().min(1).max(CURSOR_MAX_LENGTH);

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const WRITE_ERRORS = { ...READ_ERRORS, 409: ERROR_RESPONSES.idempotencyConflict, 413: ERROR_RESPONSES.payloadTooLarge, 415: ERROR_RESPONSES.unsupportedMediaType } as const;

const CLIENT_CLOSED = { description: 'The client closed the connection before the turn started (the request was waiting its turn in the conversation): nothing was written, reserved or sent to the model. No body.' } as const;

const STREAM_ERRORS = {
  ...READ_ERRORS,
  409: ERROR_RESPONSES.aiConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  499: CLIENT_CLOSED,
} as const;

const REPLAYED = ReplayedHeader.partial();

const WRITE_NOTE =
  'Requires the `Idempotency-Key` header: the same key with the same request returns the stored response, with `Idempotency-Replayed: true`; with a different request, 409 with `details.reason: idempotency`. ' +
  'The conversation is private: nothing goes to the activity.';

const STREAM_NOTE =
  'Answers `text/event-stream` (`Cache-Control: no-store`, `X-Accel-Buffering: no`, a `: ping` comment every 15 s), one event per frame (`event:` and `data:` with the JSON): ' +
  '`start`, `tool` (each query starting and ending), `delta` (the text chunks) and, at the end, `done` or `failed` with the answer as it was stored. ' +
  '**No `Idempotency-Key`**: idempotency is by the natural key generated on the client. Repeating the same request writes and calls nothing: it re-emits `start` and `done`/`failed` with what is stored; ' +
  'the same id with a different request, or already used in another conversation or workspace, is 422 `message_id_taken`; the id of an answer that is still running is 422 `answer_in_progress`. ' +
  'A new question or a retry in the conversation stops the answer in progress (it stays `stopped` with what arrived). ' +
  'Before the stream, refusals come out as JSON: 422 `model_not_available` (a model outside the catalog, retired, blocked, such as Claude Opus 5.5, or not a chat model), `provider_unavailable`, `context_not_found` (at the item index) and `nothing_to_retry`; ' +
  '409 `ai_policy_local_only` when a context item is from a local-only space, or the conversation already had local-only content, and the model is a cloud one. After the `start`, everything goes in the stream: ' +
  'the day ceiling and too many calls become `failed` with `failure.kind: limit` (ceiling and `resetsAt`), without calling the model; a provider failure, `failure.kind: provider` with the code. ' +
  'A client that closes the connection stops the answer: it stays `stopped`, and the cost of the steps already completed is charged (with no completed step, the reservation returns in full).';

const STREAM_OK = { description: 'The answer stream.', content: { 'text/event-stream': { schema: ChatStreamEventSchema } } };

export const listConversationsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/chat/conversations',
  tags: TAGS,
  summary: 'Chat conversations of the person',
  description:
    'The person\'s conversations, from the most recent (the last message, or the creation) to the oldest, with the preview of the last message without markup. ' +
    `Cursor pagination, up to ${String(CHAT_CONVERSATIONS_PAGE_MAX)} per page: the \`nextCursor\` is only valid for whoever received it.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, query: z.object({ cursor: Cursor.optional(), limit: z.string().optional().describe(`From 1 to ${String(CHAT_CONVERSATIONS_PAGE_MAX)} (default ${String(CHAT_CONVERSATIONS_PAGE_MAX)}).`) }) },
  responses: { 200: { description: 'The page of conversations.', content: { 'application/json': { schema: ListConversationsOutputSchema } } }, ...READ_ERRORS },
});

export const createConversationRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations',
  tags: TAGS,
  summary: 'Create a conversation',
  description: `${WRITE_NOTE} Without a title, the conversation is born "New conversation" and the first question gives it the title.`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, headers: IdempotencyHeader, body: { required: true, content: { 'application/json': { schema: CreateConversationInputSchema } } } },
  responses: {
    201: { description: 'The created conversation; with `Idempotency-Replayed: true` on a replay.', headers: REPLAYED, content: { 'application/json': { schema: ChatConversationSummarySchema } } },
    ...WRITE_ERRORS,
  },
});

export const getConversationRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}',
  tags: TAGS,
  summary: 'Read a conversation',
  description:
    'The last 100 messages in order, the cursor of the earlier ones (`before`), the saved selection (provider and model; null when the model is retired, blocked or ' +
    'unknown, and the chat goes back to the default) and the person\'s rating on each answer. Old answers keep the model that answered and its name, even if retired or blocked. ' +
    'An answer that failed comes with `errorCode`. Another person\'s conversation returns 404.',
  security: SESSION_SECURITY,
  request: { params: ConversationParam, query: z.object({ before: Cursor.optional() }) },
  responses: { 200: { description: 'The conversation.', content: { 'application/json': { schema: ChatConversationOutputSchema } } }, ...READ_ERRORS },
});

export const renameConversationRoute = createRoute({
  method: 'patch',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}',
  tags: TAGS,
  summary: 'Rename a conversation',
  description: WRITE_NOTE,
  security: SESSION_SECURITY,
  request: { params: ConversationParam, headers: IdempotencyHeader, body: { required: true, content: { 'application/json': { schema: RenameConversationInputSchema } } } },
  responses: {
    200: { description: 'The renamed conversation; with `Idempotency-Replayed: true` on a replay.', headers: REPLAYED, content: { 'application/json': { schema: ChatConversationSummarySchema } } },
    ...WRITE_ERRORS,
  },
});

export const deleteConversationRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}',
  tags: TAGS,
  summary: 'Delete a conversation',
  description: `${WRITE_NOTE} Deleting detaches the conversation attachments and marks the files for cleanup; the ratings stay for the golden set.`,
  security: SESSION_SECURITY,
  request: { params: ConversationParam, headers: IdempotencyHeader },
  responses: {
    200: { description: 'The id of the deleted conversation; with `Idempotency-Replayed: true` on a replay.', headers: REPLAYED, content: { 'application/json': { schema: DeleteConversationResponseSchema } } },
    ...WRITE_ERRORS,
  },
});

export const sendChatMessageRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages',
  tags: TAGS,
  summary: 'Send a question and receive the answer over SSE',
  description: `The natural key is \`messageId\`. ${STREAM_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: ConversationParam, body: { required: true, content: { 'application/json': { schema: ChatSendInputSchema } } } },
  responses: { 200: STREAM_OK, ...STREAM_ERRORS },
});

export const sendFirstChatMessageRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/messages',
  tags: TAGS,
  summary: 'Send the first question, which creates the conversation, and receive the answer over SSE',
  description:
    'The conversation is born together with the question, with its title: the `start` brings the `conversationId`, and the following questions go to the conversation route. ' +
    'A refusal before the stream leaves no conversation. A repeat of the same `messageId` (the first question of a conversation of the person, with the same text and context) re-emits what is stored; ' +
    `any other use of the id is 422 \`message_id_taken\`. The natural key is \`messageId\`. ${STREAM_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: WorkspaceParam, body: { required: true, content: { 'application/json': { schema: ChatSendInputSchema } } } },
  responses: { 200: STREAM_OK, ...STREAM_ERRORS },
});

export const retryChatMessageRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/retry',
  tags: TAGS,
  summary: 'Retry the last question and receive the answer over SSE',
  description: `Only when the last answer failed; creates another answer, with the model chosen now. The natural key is \`answerId\`. ${STREAM_NOTE}`,
  security: SESSION_SECURITY,
  request: { params: ConversationParam, body: { required: true, content: { 'application/json': { schema: ChatRetryInputSchema } } } },
  responses: { 200: STREAM_OK, ...STREAM_ERRORS },
});

export const rateChatMessageRoute = createRoute({
  method: 'put',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating',
  tags: TAGS,
  summary: 'Rate an answer',
  description:
    `${WRITE_NOTE} Only a \`done\` or \`stopped\` answer (otherwise 422 \`message_not_rateable\`); one rating per person, replaced in place. ` +
    'Reason and note only on the negative; the negative goes into the golden set queue with the cause of the reason.',
  security: SESSION_SECURITY,
  request: { params: MessageParam, headers: IdempotencyHeader, body: { required: true, content: { 'application/json': { schema: ChatRateInputSchema } } } },
  responses: {
    200: { description: 'The rating as it ended up; with `Idempotency-Replayed: true` on a replay.', headers: REPLAYED, content: { 'application/json': { schema: ChatRatingResponseSchema } } },
    ...WRITE_ERRORS,
  },
});

export const unrateChatMessageRoute = createRoute({
  method: 'delete',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/rating',
  tags: TAGS,
  summary: 'Remove the rating of an answer',
  description: `${WRITE_NOTE} Without a rating, nothing changes; a rating whose golden set candidate was already decided returns 422 \`rating_reviewed\`.`,
  security: SESSION_SECURITY,
  request: { params: MessageParam, headers: IdempotencyHeader },
  responses: {
    200: { description: 'The removed rating; with `Idempotency-Replayed: true` on a replay.', headers: REPLAYED, content: { 'application/json': { schema: ChatRatingResponseSchema } } },
    ...WRITE_ERRORS,
  },
});

const PROPOSAL_NOTE =
  'Only the author of the conversation (another person gets 404 `conversation`; an agent, 403). The proposal must be in the answer (otherwise 404 `chat_message`) and pending: ' +
  `one already accepted or discarded returns 422 \`${CHAT_PROPOSAL_DECIDED}\` on \`proposalId\`.`;

export const acceptChatProposalRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept',
  tags: TAGS,
  summary: 'Accept the task proposal of an answer',
  description:
    `${WRITE_NOTE} ${PROPOSAL_NOTE} Creates the chosen tasks (\`taskIndexes\`, 1 to 20, without repeats; an index outside the proposal returns 422 \`${CHAT_PROPOSAL_INDEX_OUT_OF_RANGE}\`) ` +
    'in the chosen list (archived or from another workspace returns 404 `list`; one in a "Local only" space is valid, because the person is the one creating), in the proposal order, ' +
    'with the person as the author, and records the outcome `accepted`, all in a single transaction.',
  security: SESSION_SECURITY,
  request: { params: ProposalParam, headers: IdempotencyHeader, body: { required: true, content: { 'application/json': { schema: ChatAcceptProposalInputSchema } } } },
  responses: {
    200: {
      description: 'The outcome, with the created tasks (id, ref and title); with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatProposalDecisionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const discardChatProposalRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/discard',
  tags: TAGS,
  summary: 'Discard the task proposal of an answer',
  description: `${WRITE_NOTE} ${PROPOSAL_NOTE} No body; only records the outcome \`discarded\`, creating nothing.`,
  security: SESSION_SECURITY,
  request: { params: ProposalParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The outcome `discarded`; with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatProposalDecisionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export const chatContextOptionsRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/chat/context-options',
  tags: TAGS,
  summary: 'Items for the context of a question (the + menu)',
  description:
    'Non-archived tasks (the most recent first, the hint is the ref), lists (the hint is the path), docs and files the person can read, filtered by `q` on the title ' +
    `without accents and ignoring case, up to \`limit\` per type (1 to ${String(CHAT_CONTEXT_OPTIONS_MAX)}, default ${String(CHAT_CONTEXT_OPTIONS_MAX)}).`,
  security: SESSION_SECURITY,
  request: {
    params: WorkspaceParam,
    query: z.object({ q: z.string().max(200).optional(), kind: ChatContextKind.optional(), limit: z.string().optional() }),
  },
  responses: { 200: { description: 'The items.', content: { 'application/json': { schema: ChatContextOptionsOutputSchema } } }, ...READ_ERRORS },
});

function chatProvider(runtime: AiRuntime, provider: string, model: string): AiProviderEntry {
  const entry = runtime.provider(provider);
  if (entry === undefined || !entry.models.some((candidate) => candidate.id === model && candidate.purpose === 'chat')) {
    throw new DomainFailure(validation([{ path: ['model'], code: 'model_not_available' }]));
  }
  if (entry.unavailable !== null) throw new DomainFailure(validation([{ path: ['provider'], code: 'provider_unavailable' }]));
  return entry;
}

const CLIENT_GONE = (): Response => new Response(null, { status: 499 });

export interface ChatHandlers {
  readonly listConversations: RouteHandler<typeof listConversationsRoute, AppEnv>;
  readonly createConversation: RouteHandler<typeof createConversationRoute, AppEnv>;
  readonly getConversation: RouteHandler<typeof getConversationRoute, AppEnv>;
  readonly renameConversation: RouteHandler<typeof renameConversationRoute, AppEnv>;
  readonly deleteConversation: RouteHandler<typeof deleteConversationRoute, AppEnv>;
  readonly send: RouteHandler<typeof sendChatMessageRoute, AppEnv>;
  readonly sendFirst: RouteHandler<typeof sendFirstChatMessageRoute, AppEnv>;
  readonly retry: RouteHandler<typeof retryChatMessageRoute, AppEnv>;
  readonly rate: RouteHandler<typeof rateChatMessageRoute, AppEnv>;
  readonly unrate: RouteHandler<typeof unrateChatMessageRoute, AppEnv>;
  readonly acceptProposal: RouteHandler<typeof acceptChatProposalRoute, AppEnv>;
  readonly discardProposal: RouteHandler<typeof discardChatProposalRoute, AppEnv>;
  readonly contextOptions: RouteHandler<typeof chatContextOptionsRoute, AppEnv>;
}

export function chatHandlers(deps: AppDeps): ChatHandlers {
  const runs = new ChatRuns();
  const pingMs = SSE_PING_MS;

  async function turn(c: Context<AppEnv>, ctx: ExecutionContext, conversationId: string, input: StartChatTurnInput, naturalKey: string, path: string): Promise<Response> {
    const config = await deps.core.loadAiConfig(ctx);
    const runtime = deps.ai.runtimeFor(config);
    const entry = chatProvider(runtime, input.provider, input.model);
    const user = c.get('user');
    const request: StartChatTurnInput = { ...input, providerKind: entry.kind };
    const signal = c.req.raw.signal;
    const gone = () => signal.aborted;
    return runs.exclusive(conversationId, async () => {
      if (gone()) return CLIENT_GONE();
      if (runs.running(conversationId, ctx.actorId, naturalKey)) throw new DomainFailure(validation([{ path: [path], code: 'answer_in_progress' }]));
      const running = runs.runningAnswer(conversationId, ctx.actorId);
      const verdict = running === null ? null : await deps.core.checkChatTurn(ctx, conversationId, request, running);
      if (gone()) return CLIENT_GONE();
      if (verdict === 'start') await runs.takeOver(conversationId, ctx.actorId);
      if (gone()) return CLIENT_GONE();
      const started = await deps.core.startChatTurn(ctx, conversationId, request);
      const traceId = c.get('traceId');
      if (started.kind === 'replay') return replayStream(deps, ctx, { traceId, pingMs }, started);
      return startedStream({ deps, runs, context: ctx, runtime, abilities: config.brainAbilities, entry, model: input.model, traceId, user, here: input.here ?? null, requestSignal: signal, pingMs }, started);
    });
  }

  async function firstTurn(c: Context<AppEnv>, ctx: ExecutionContext, body: StartFirstChatTurnInput): Promise<Response> {
    const config = await deps.core.loadAiConfig(ctx);
    const runtime = deps.ai.runtimeFor(config);
    const entry = chatProvider(runtime, body.provider, body.model);
    const signal = c.req.raw.signal;
    const gone = () => signal.aborted;
    return runs.exclusive(`first:${ctx.actorId}:${body.messageId}`, async () => {
      if (gone()) return CLIENT_GONE();
      const started = await deps.core.startFirstChatTurn(ctx, { ...body, providerKind: entry.kind });
      const traceId = c.get('traceId');
      if (started.kind === 'replay') {
        if (runs.running(started.conversationId, ctx.actorId, body.messageId)) throw new DomainFailure(validation([{ path: ['messageId'], code: 'answer_in_progress' }]));
        return replayStream(deps, ctx, { traceId, pingMs }, started);
      }
      return startedStream({ deps, runs, context: ctx, runtime, abilities: config.brainAbilities, entry, model: body.model, traceId, user: c.get('user'), here: body.here ?? null, requestSignal: signal, pingMs }, started);
    });
  }

  return {
    listConversations: async (c) => {
      const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
      const query = c.req.valid('query');
      return c.json(await deps.core.listConversations(ctx, query), 200);
    },
    createConversation: async (c) => {
      const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
      const { response, replayed } = await deps.core.createConversation(ctx, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 201);
    },
    getConversation: async (c) => {
      const { workspaceId, conversationId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const conversation = await deps.core.getConversation(ctx, conversationId, c.req.valid('query'));
      const { selection } = conversation;
      const offered = selection !== null && offeredChatModel(selection.provider, selection.model) !== undefined;
      return c.json({ ...conversation, selection: offered ? selection : null, messages: conversation.messages.map(withModelName) }, 200);
    },
    renameConversation: async (c) => {
      const { workspaceId, conversationId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.renameConversation(ctx, conversationId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    deleteConversation: async (c) => {
      const { workspaceId, conversationId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.deleteConversation(ctx, conversationId, c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    send: async (c) => {
      const { workspaceId, conversationId } = c.req.valid('param');
      const body = c.req.valid('json');
      const ctx = await executionContext(deps, c, workspaceId);
      return turn(c, ctx, conversationId, { kind: 'send', providerKind: 'cloud', ...body }, body.messageId, 'messageId');
    },
    sendFirst: async (c) => {
      const body = c.req.valid('json');
      const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
      return firstTurn(c, ctx, { ...body, providerKind: 'cloud' });
    },
    retry: async (c) => {
      const { workspaceId, conversationId } = c.req.valid('param');
      const body = c.req.valid('json');
      const ctx = await executionContext(deps, c, workspaceId);
      return turn(c, ctx, conversationId, { kind: 'retry', providerKind: 'cloud', ...body }, body.answerId, 'answerId');
    },
    rate: async (c) => {
      const { workspaceId, conversationId, messageId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.rateChatMessage(ctx, conversationId, messageId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    unrate: async (c) => {
      const { workspaceId, conversationId, messageId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.unrateChatMessage(ctx, conversationId, messageId, c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    acceptProposal: async (c) => {
      const { workspaceId, conversationId, messageId, proposalId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.acceptChatProposal(ctx, conversationId, messageId, proposalId, c.req.valid('json'), c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    discardProposal: async (c) => {
      const { workspaceId, conversationId, messageId, proposalId } = c.req.valid('param');
      const ctx = await executionContext(deps, c, workspaceId);
      const { response, replayed } = await deps.core.discardChatProposal(ctx, conversationId, messageId, proposalId, c.req.valid('header')['idempotency-key']);
      if (replayed) c.header('Idempotency-Replayed', 'true');
      return c.json(response, 200);
    },
    contextOptions: async (c) => {
      const ctx = await executionContext(deps, c, c.req.valid('param').workspaceId);
      return c.json(await deps.core.listChatContextOptions(ctx, c.req.valid('query')), 200);
    },
  };
}
