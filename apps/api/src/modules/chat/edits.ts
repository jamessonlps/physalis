import { CHAT_EDIT_ALREADY_UNDONE, CHAT_EDIT_CHANGED_AFTER, CHAT_EDIT_NOT_APPLIED, ChatDocActionId, ChatDocEditId, ChatEditId, ChatMessageId, ChatStructureActionId, ChatUndoDocActionResponse, ChatUndoDocEditResponse, ChatUndoEditResponse, ChatUndoStructureActionResponse, ConversationId } from '@physalis/contracts';
import { createRoute, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, IdempotencyHeader, ReplayedHeader, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['Chat'];

const EditParam = WorkspaceParam.extend({ conversationId: ConversationId, messageId: ChatMessageId, editId: ChatEditId });
const ChatUndoEditResponseSchema = ChatUndoEditResponse.extend({}).openapi('ChatUndoEditResponse');
const REPLAYED = ReplayedHeader.partial();

const WRITE_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  409: ERROR_RESPONSES.idempotencyConflict,
  413: ERROR_RESPONSES.payloadTooLarge,
  415: ERROR_RESPONSES.unsupportedMediaType,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

export const undoChatEditRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo',
  tags: TAGS,
  summary: 'Undo a task edit made by the Brain',
  description:
    'Requires the `Idempotency-Key` header: the same key returns the stored response, with `Idempotency-Replayed: true`. No body. ' +
    'Only the author of the conversation (another person\'s conversation or one from another workspace returns 404 `conversation`; an agent, 403). A response or an edit that does not exist in that conversation returns 404 `chat_message`, ' +
    'and a task that no longer exists, 404 `task`. Only the fields the edit changed go back to their previous value, with the activity in the name of the person, ' +
    `if the task revision is still the one from after the edit; if the task changed afterwards, it returns 422 \`${CHAT_EDIT_CHANGED_AFTER}\` on \`editId\` and writes nothing. ` +
    'An edit that was already undone returns 200 with the same outcome, writing nothing.',
  security: SESSION_SECURITY,
  request: { params: EditParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The edit with the `undone` state; with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatUndoEditResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function undoChatEditHandler(deps: AppDeps): RouteHandler<typeof undoChatEditRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId, messageId, editId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.undoChatTaskEdit(ctx, conversationId, messageId, editId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

const DocActionParam = WorkspaceParam.extend({ conversationId: ConversationId, messageId: ChatMessageId, actionId: ChatDocActionId });
const ChatUndoDocActionResponseSchema = ChatUndoDocActionResponse.extend({}).openapi('ChatUndoDocActionResponse');

export const undoChatDocActionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo',
  tags: TAGS,
  summary: 'Undo a doc action made by the Brain',
  description:
    'Requires the `Idempotency-Key` header: the same key returns the stored response, with `Idempotency-Replayed: true`. No body. ' +
    'Only the author of the conversation (another person\'s conversation or one from another workspace returns 404 `conversation`; an agent, 403). A response or an action that does not exist in that conversation (also one whose doc was deleted for good) returns 404 `chat_message`. ' +
    'The inverse action is applied in the name of the person: archiving is undone by restoring from "Archived", sending to the "Trash" by restoring from it, and each restore by archiving or sending to the "Trash" again, ' +
    `if the doc is still in the state the action left it and nobody archived, deleted or restored it after; otherwise it returns 422 \`${CHAT_EDIT_CHANGED_AFTER}\` on \`actionId\` and writes nothing. ` +
    'The refusals of the inverse action are the person\'s (`location_archived` when its space, folder or list is archived). An action that was already undone returns 200 with the same outcome, writing nothing.',
  security: SESSION_SECURITY,
  request: { params: DocActionParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The action with the `undone` state and where the doc is now; with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatUndoDocActionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function undoChatDocActionHandler(deps: AppDeps): RouteHandler<typeof undoChatDocActionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId, messageId, actionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.undoChatDocAction(ctx, conversationId, messageId, actionId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

const DocEditParam = WorkspaceParam.extend({ conversationId: ConversationId, messageId: ChatMessageId, editId: ChatDocEditId });
const ChatUndoDocEditResponseSchema = ChatUndoDocEditResponse.extend({}).openapi('ChatUndoDocEditResponse');

export const undoChatDocEditRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo',
  tags: TAGS,
  summary: 'Undo a doc edit made by the Brain',
  description:
    'Requires the `Idempotency-Key` header: the same key returns the stored response, with `Idempotency-Replayed: true`. No body. ' +
    'Only the author of the conversation (another person\'s conversation, a deleted one or one from another workspace returns 404 `conversation`; an agent, 403). A response or a card that does not exist in that conversation (also one whose doc was deleted for good) returns 404 `chat_message`; a doc archived or in the "Trash", 404 `doc`. ' +
    'The revert of that edit alone is planned over the last version of the doc: the passages it changed go back and the ones that changed after it stay; the `undo` operation goes to the queue and the collaboration server applies it on the live doc. ' +
    `Refusals on \`editId\`, writing nothing: 422 \`${CHAT_EDIT_ALREADY_UNDONE}\` (the card was already undone, also when that undo failed; the same key repeats the answer), ` +
    `422 \`${CHAT_EDIT_NOT_APPLIED}\` (the edit is still in the queue, failed or changed nothing) and 422 \`${CHAT_EDIT_CHANGED_AFTER}\` (every passage changed after the edit).`,
  security: SESSION_SECURITY,
  request: { params: DocEditParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The card with the undo in the queue and the numbers of the passages that go back and that stay; with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatUndoDocEditResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function undoChatDocEditHandler(deps: AppDeps): RouteHandler<typeof undoChatDocEditRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId, messageId, editId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.undoChatDocEdit(ctx, conversationId, messageId, editId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}

const StructureActionParam = WorkspaceParam.extend({ conversationId: ConversationId, messageId: ChatMessageId, actionId: ChatStructureActionId });
const ChatUndoStructureActionResponseSchema = ChatUndoStructureActionResponse.extend({}).openapi('ChatUndoStructureActionResponse');

export const undoChatStructureActionRoute = createRoute({
  method: 'post',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo',
  tags: TAGS,
  summary: 'Undo a structure action made by the Brain',
  description:
    'Requires the `Idempotency-Key` header: the same key returns the stored response, with `Idempotency-Replayed: true`. No body. ' +
    'Only the author of the conversation (another person\'s conversation or one from another workspace returns 404 `conversation`; an agent, 403). A response or an action that does not exist in that conversation (also one whose doc was deleted for good) returns 404 `chat_message`. ' +
    'A move or a reorder goes back to the container and the position of before, in the name of the person, while the node is still in the container and at the position the Brain left it and is not archived, in the "Trash" or under an archived folder; ' +
    'a created folder or list is archived while it has no visible child and is not archived. ' +
    `Otherwise, and on any refusal of the move back (a folder too deep, a change of AI policy, a place archived), it returns 422 \`${CHAT_EDIT_CHANGED_AFTER}\` on \`actionId\` and writes nothing. ` +
    'An action that was already undone returns 200 with the same outcome, writing nothing.',
  security: SESSION_SECURITY,
  request: { params: StructureActionParam, headers: IdempotencyHeader },
  responses: {
    200: {
      description: 'The action with the `undone` state, the paths with the names of now and where the node is now; with `Idempotency-Replayed: true` on a replay.',
      headers: REPLAYED,
      content: { 'application/json': { schema: ChatUndoStructureActionResponseSchema } },
    },
    ...WRITE_ERRORS,
  },
});

export function undoChatStructureActionHandler(deps: AppDeps): RouteHandler<typeof undoChatStructureActionRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId, messageId, actionId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const { response, replayed } = await deps.core.undoChatStructureAction(ctx, conversationId, messageId, actionId, c.req.valid('header')['idempotency-key']);
    if (replayed) c.header('Idempotency-Replayed', 'true');
    return c.json(response, 200);
  };
}
