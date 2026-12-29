import { catalogModel, catalogProvider } from '@physalis/ai';
import { ChatExportFormat, ChatUsageOutput, ConversationId, type AiProviderKind } from '@physalis/contracts';
import { encodeExtendedValue } from '@physalis/core';
import { createRoute, z, type RouteHandler } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../platform/deps.ts';
import { ERROR_RESPONSES, executionContext, SESSION_SECURITY, WorkspaceParam } from '../../platform/http/route-kit.ts';

const TAGS = ['Chat'];

const ConversationParam = WorkspaceParam.extend({ conversationId: ConversationId });
const ChatUsageOutputSchema = ChatUsageOutput.extend({}).openapi('ChatUsageOutput');

const READ_ERRORS = {
  401: ERROR_RESPONSES.unauthenticated,
  403: ERROR_RESPONSES.forbidden,
  404: ERROR_RESPONSES.notFound,
  422: ERROR_RESPONSES.validation,
  500: ERROR_RESPONSES.internal,
} as const;

const MARKDOWN = { 'text/markdown': { schema: z.string().openapi({ type: 'string' }) } } as const;

export const exportChatConversationRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/export',
  tags: TAGS,
  summary: 'Export the conversation as Markdown',
  description:
    'The whole conversation (no pagination), as `text/markdown; charset=utf-8`, to download: `Content-Disposition: attachment` with a safe `filename` ' +
    '(the title without accents and only `[a-z0-9-]`, up to 60 characters, falling back to `conversation` in `en` or `conversa` in `pt-BR`, plus `-YYYY-MM-DD.md` of the start date) ' +
    'and a UTF-8 `filename*` with the original title. ' +
    'Labels, dates and times follow the profile locale (`en` or `pt-BR`) and time zone: in `en`, `## Question (Oct 27, 2026 2:32 PM)` and `### Response — <provider> <model>`; ' +
    'in `pt-BR`, `## Pergunta (27/10/2026 14:32)` and `### Resposta — <provider> <model>`. The file brings the title, the start date and how many questions; per turn, the tools used, ' +
    'the sources as notes `[n]: REF — title`, the task proposal with its outcome (Created/Criadas, Discarded/Descartada, Replaced/Substituída or Pending/Pendente), ' +
    'Brain task/doc edits and actions, and the mark of an interrupted, streaming or failed answer. ' +
    'The text of the person and of the model goes as it is, without the source block mark. Only `format=md` exists (another one, or none, returns 422 on `format`). ' +
    'Only the author exports: another person\'s conversation or one from another workspace returns 404; an agent, 403. Writes nothing.',
  security: SESSION_SECURITY,
  request: { params: ConversationParam, query: z.object({ format: ChatExportFormat.describe('Only `md`.') }) },
  responses: { 200: { description: 'The conversation Markdown, as an attachment.', content: MARKDOWN }, ...READ_ERRORS },
});

export const chatUsageRoute = createRoute({
  method: 'get',
  path: '/workspaces/{workspaceId}/chat/conversations/{conversationId}/usage',
  tags: TAGS,
  summary: 'The AI usage of a conversation',
  description:
    'The input and output tokens, the calls and the cost (in dollar micros) of the conversation answers, by provider and model, from the most expensive to the cheapest, plus the total. ' +
    'Only settled calls count: a released reservation (no cost) is left out. The local provider costs 0. `modelName` comes from the catalog, which keeps the name of retired and ' +
    'blocked models (the id when the catalog does not know the model). A conversation with no settled answer: empty `byModel` and a zeroed total. ' +
    'Only the author reads (another person or another workspace returns 404; an agent, 403).',
  security: SESSION_SECURITY,
  request: { params: ConversationParam },
  responses: { 200: { description: 'The conversation usage.', content: { 'application/json': { schema: ChatUsageOutputSchema } } }, ...READ_ERRORS },
});

export function chatModelLabel(provider: string, model: string): string {
  const providerName = catalogProvider(provider)?.name ?? provider;
  const modelName = chatModelName(provider, model);
  return modelName.toLowerCase().startsWith(providerName.toLowerCase()) ? modelName : `${providerName} ${modelName}`;
}

export function chatModelName(provider: string, model: string): string {
  return catalogModel(provider, model)?.name ?? model;
}

export function chatProviderKind(provider: string): AiProviderKind {
  return catalogProvider(provider)?.kind ?? 'cloud';
}

export function exportChatConversationHandler(deps: AppDeps): RouteHandler<typeof exportChatConversationRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    const exported = await deps.core.exportChatConversation(ctx, conversationId, c.req.valid('query'), { modelLabel: chatModelLabel });
    return c.body(exported.markdown, 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename="${exported.fileName}"; filename*=UTF-8''${encodeExtendedValue(exported.displayName)}`,
    });
  };
}

export function chatUsageHandler(deps: AppDeps): RouteHandler<typeof chatUsageRoute, AppEnv> {
  return async (c) => {
    const { workspaceId, conversationId } = c.req.valid('param');
    const ctx = await executionContext(deps, c, workspaceId);
    return c.json(await deps.core.getChatUsage(ctx, conversationId, { providerKind: chatProviderKind, modelName: chatModelName }), 200);
  };
}
