import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { undoChatDocActionHandler, undoChatDocActionRoute, undoChatDocEditHandler, undoChatDocEditRoute, undoChatEditHandler, undoChatEditRoute, undoChatStructureActionHandler, undoChatStructureActionRoute } from './edits.ts';
import { chatUsageHandler, chatUsageRoute, exportChatConversationHandler, exportChatConversationRoute } from './export.ts';
import {
  acceptChatProposalRoute,
  chatContextOptionsRoute,
  chatHandlers,
  createConversationRoute,
  deleteConversationRoute,
  discardChatProposalRoute,
  getConversationRoute,
  listConversationsRoute,
  rateChatMessageRoute,
  renameConversationRoute,
  retryChatMessageRoute,
  sendChatMessageRoute,
  sendFirstChatMessageRoute,
  unrateChatMessageRoute,
} from './routes.ts';

export function registerChatModule(app: AppOpenApi, deps: AppDeps): void {
  const session = sessionMiddleware(deps);
  const chat = chatHandlers(deps);
  app.openapi({ ...listConversationsRoute, middleware: session }, chat.listConversations);
  app.openapi({ ...createConversationRoute, middleware: session }, chat.createConversation);
  app.openapi({ ...getConversationRoute, middleware: session }, chat.getConversation);
  app.openapi({ ...renameConversationRoute, middleware: session }, chat.renameConversation);
  app.openapi({ ...deleteConversationRoute, middleware: session }, chat.deleteConversation);
  app.openapi({ ...sendFirstChatMessageRoute, middleware: session }, chat.sendFirst);
  app.openapi({ ...sendChatMessageRoute, middleware: session }, chat.send);
  app.openapi({ ...retryChatMessageRoute, middleware: session }, chat.retry);
  app.openapi({ ...rateChatMessageRoute, middleware: session }, chat.rate);
  app.openapi({ ...unrateChatMessageRoute, middleware: session }, chat.unrate);
  app.openapi({ ...acceptChatProposalRoute, middleware: session }, chat.acceptProposal);
  app.openapi({ ...discardChatProposalRoute, middleware: session }, chat.discardProposal);
  app.openapi({ ...chatContextOptionsRoute, middleware: session }, chat.contextOptions);
  app.openapi({ ...exportChatConversationRoute, middleware: session }, exportChatConversationHandler(deps));
  app.openapi({ ...chatUsageRoute, middleware: session }, chatUsageHandler(deps));
  app.openapi({ ...undoChatEditRoute, middleware: session }, undoChatEditHandler(deps));
  app.openapi({ ...undoChatDocActionRoute, middleware: session }, undoChatDocActionHandler(deps));
  app.openapi({ ...undoChatDocEditRoute, middleware: session }, undoChatDocEditHandler(deps));
  app.openapi({ ...undoChatStructureActionRoute, middleware: session }, undoChatStructureActionHandler(deps));
}
