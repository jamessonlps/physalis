import {
  ChatAcceptProposalInput,
  ChatContextOptionsOutput,
  ChatConversationOutput,
  ChatConversationSummary,
  ChatProposalDecisionResponse,
  ChatRateInput,
  ChatRatingResponse,
  ChatRetryInput,
  ChatSendInput,
  ChatStreamEvent,
  CreateConversationInput,
  DeleteConversationResponse,
  ListConversationsOutput,
  RenameConversationInput,
} from '@physalis/contracts';
import { z } from '@hono/zod-openapi';

export const ChatConversationSummarySchema = ChatConversationSummary.extend({}).openapi('ChatConversationSummary');
export const ListConversationsOutputSchema = ListConversationsOutput.extend({ items: z.array(ChatConversationSummarySchema) }).openapi('ListConversationsOutput');
export const ChatConversationOutputSchema = ChatConversationOutput.extend({}).openapi('ChatConversationOutput');
export const CreateConversationInputSchema = CreateConversationInput.extend({}).openapi('CreateConversationInput');
export const RenameConversationInputSchema = RenameConversationInput.extend({}).openapi('RenameConversationInput');
export const DeleteConversationResponseSchema = DeleteConversationResponse.extend({}).openapi('DeleteConversationResponse');
export const ChatSendInputSchema = ChatSendInput.extend({}).openapi('ChatSendInput');
export const ChatRetryInputSchema = ChatRetryInput.extend({}).openapi('ChatRetryInput');
export const ChatRateInputSchema = z.strictObject(ChatRateInput.shape).openapi('ChatRateInput');
export const ChatRatingResponseSchema = ChatRatingResponse.extend({}).openapi('ChatRatingResponse');
export const ChatContextOptionsOutputSchema = ChatContextOptionsOutput.extend({}).openapi('ChatContextOptionsOutput');
export const ChatAcceptProposalInputSchema = z.strictObject(ChatAcceptProposalInput.shape).openapi('ChatAcceptProposalInput');
export const ChatProposalDecisionResponseSchema = ChatProposalDecisionResponse.extend({}).openapi('ChatProposalDecisionResponse');
const [startEvent, toolEvent, deltaEvent, doneEvent, failedEvent] = ChatStreamEvent.options;
export const ChatStreamEventSchema = z
  .discriminatedUnion('type', [startEvent.extend({}), toolEvent.extend({}), deltaEvent.extend({}), doneEvent.extend({}), failedEvent.extend({})])
  .openapi('ChatStreamEvent');
