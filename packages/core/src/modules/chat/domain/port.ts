import type {
  ChatAcceptProposalInput,
  ChatDocActionKind,
  ChatDocEditInput,
  ChatDocListItem,
  ChatHierarchyOutput,
  ChatListDocsInput,
  ChatProposalFile,
  ChatProposalOutcome,
  ChatTaskProposal,
  ChatContextOptionsInput,
  ChatContextOptionsOutput,
  ChatConversationOutput,
  ChatExportOutput,
  ChatRateInput,
  ChatSource,
  ChatTaskAttachInput,
  ChatTaskDocLinkInput,
  ChatTaskEditInput,
  ChatUsageOutput,
  CreateConversationInput,
  ExecutionContextInput,
  GetConversationInput,
  GoldenDecisionInput,
  ListConversationsInput,
  ListConversationsOutput,
  ListGoldenReviewInput,
  ListGoldenReviewOutput,
  RenameConversationInput,
} from '@physalis/contracts';

import type { ChatDocEditResult, ChatDocLinkResult, ChatEditOptions, ChatEditTarget, ChatTaskAttachResult, ChatTaskEditResult } from './chat-edit-texts.ts';
import type { ChatModelLabel } from './chat-markdown.ts';
import type { ChatDocActionResult } from './chat-doc-actions.ts';
import type { ChatStructureActionResult, ChatStructureRequest } from './chat-structure-actions.ts';
import type { ChatConversationResult, ChatProposalDecisionResult, ChatRatingResult, ChatUndoDocActionResult, ChatUndoDocEditResult, ChatUndoEditResult, ChatUndoStructureActionResult, DeleteConversationResult, FinishChatTurnResult, GoldenDecisionResult } from './results.ts';
import type { ChatUsageCatalog } from './chat-usage.ts';
import type { ChatListTasksInput, ChatSourceOptions, FinishChatTurnInput, StartChatTurnInput, StartChatTurnResult, StartFirstChatTurnInput } from './chat.ts';

export interface ChatCore {
  listConversations(context: ExecutionContextInput, input: ListConversationsInput): Promise<ListConversationsOutput>;
  createConversation(context: ExecutionContextInput, input: CreateConversationInput, idempotencyKey: string): Promise<ChatConversationResult>;
  getConversation(context: ExecutionContextInput, conversationId: string, input: GetConversationInput): Promise<ChatConversationOutput>;
  renameConversation(context: ExecutionContextInput, conversationId: string, input: RenameConversationInput, idempotencyKey: string): Promise<ChatConversationResult>;
  deleteConversation(context: ExecutionContextInput, conversationId: string, idempotencyKey: string): Promise<DeleteConversationResult>;
  startChatTurn(context: ExecutionContextInput, conversationId: string, input: StartChatTurnInput): Promise<StartChatTurnResult>;
  checkChatTurn(context: ExecutionContextInput, conversationId: string, input: StartChatTurnInput, runningAnswerId: string): Promise<'start' | 'replay'>;
  finishChatTurn(context: ExecutionContextInput, conversationId: string, answerId: string, input: FinishChatTurnInput): Promise<FinishChatTurnResult>;
  rateChatMessage(context: ExecutionContextInput, conversationId: string, messageId: string, input: ChatRateInput, idempotencyKey: string): Promise<ChatRatingResult>;
  unrateChatMessage(context: ExecutionContextInput, conversationId: string, messageId: string, idempotencyKey: string): Promise<ChatRatingResult>;
  readChatSource(context: ExecutionContextInput, ref: string, options: ChatSourceOptions & { readonly query: string | null }): Promise<ChatSource | null>;
  describeChatSources(context: ExecutionContextInput, refs: readonly string[], options: ChatSourceOptions): Promise<ChatSource[]>;
  listChatTasks(context: ExecutionContextInput, input: ChatListTasksInput, options: ChatSourceOptions): Promise<ChatSource[] | null>;
  expandChatContext(context: ExecutionContextInput, ref: string, depth: 1 | 2, options: ChatSourceOptions): Promise<ChatSource[] | null>;
  listChatContextOptions(context: ExecutionContextInput, input: ChatContextOptionsInput): Promise<ChatContextOptionsOutput>;
  exportChatConversation(context: ExecutionContextInput, conversationId: string, input: { readonly format: string }, options?: { readonly modelLabel?: ChatModelLabel }): Promise<ChatExportOutput>;
  getChatUsage(context: ExecutionContextInput, conversationId: string, catalog: ChatUsageCatalog): Promise<ChatUsageOutput>;
  chatProposalList(context: ExecutionContextInput, listId: string): Promise<{ readonly localOnly: boolean } | null>;
  chatProposalFiles(context: ExecutionContextInput, refs: readonly string[], options: ChatSourceOptions): Promise<ChatProposalFile[]>;
  chatProposalStatus(
    context: ExecutionContextInput,
    conversationId: string,
    proposalId: string,
  ): Promise<{ readonly proposal: ChatTaskProposal; readonly outcome: ChatProposalOutcome | null } | null>;
  acceptChatProposal(
    context: ExecutionContextInput,
    conversationId: string,
    messageId: string,
    proposalId: string,
    input: ChatAcceptProposalInput,
    idempotencyKey: string,
  ): Promise<ChatProposalDecisionResult>;
  discardChatProposal(context: ExecutionContextInput, conversationId: string, messageId: string, proposalId: string, idempotencyKey: string): Promise<ChatProposalDecisionResult>;
  applyChatTaskEdit(context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskEditInput, options: ChatEditOptions): Promise<ChatTaskEditResult>;
  applyChatTaskAttach(context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskAttachInput, options: ChatEditOptions): Promise<ChatTaskAttachResult>;
  applyChatDocEdit(context: ExecutionContextInput, target: ChatEditTarget, input: ChatDocEditInput, options: ChatEditOptions): Promise<ChatDocEditResult>;
  applyChatDocLink(context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskDocLinkInput, options: ChatEditOptions): Promise<ChatDocLinkResult>;
  applyChatDocUnlink(context: ExecutionContextInput, target: ChatEditTarget, input: ChatTaskDocLinkInput, options: ChatEditOptions): Promise<ChatDocLinkResult>;
  undoChatTaskEdit(context: ExecutionContextInput, conversationId: string, messageId: string, editId: string, idempotencyKey: string): Promise<ChatUndoEditResult>;
  applyChatDocAction(
    context: ExecutionContextInput,
    target: ChatEditTarget,
    input: { readonly ref: string; readonly action: ChatDocActionKind },
    options: ChatEditOptions,
  ): Promise<ChatDocActionResult>;
  undoChatDocAction(context: ExecutionContextInput, conversationId: string, messageId: string, actionId: string, idempotencyKey: string): Promise<ChatUndoDocActionResult>;
  undoChatDocEdit(context: ExecutionContextInput, conversationId: string, messageId: string, editId: string, idempotencyKey: string): Promise<ChatUndoDocEditResult>;
  listChatDocs(context: ExecutionContextInput, input: ChatListDocsInput, options: { readonly hideLocalOnly: boolean }): Promise<ChatDocListItem[]>;
  applyChatStructureAction(context: ExecutionContextInput, target: ChatEditTarget, request: ChatStructureRequest, options: ChatEditOptions): Promise<ChatStructureActionResult>;
  undoChatStructureAction(context: ExecutionContextInput, conversationId: string, messageId: string, actionId: string, idempotencyKey: string): Promise<ChatUndoStructureActionResult>;
  listChatHierarchy(context: ExecutionContextInput, options: { readonly hideLocalOnly: boolean }): Promise<ChatHierarchyOutput>;
  listGoldenReview(context: ExecutionContextInput, input: ListGoldenReviewInput): Promise<ListGoldenReviewOutput>;
  decideGoldenCandidate(context: ExecutionContextInput, candidateId: string, input: GoldenDecisionInput, idempotencyKey: string): Promise<GoldenDecisionResult>;
  startFirstChatTurn(context: ExecutionContextInput, input: StartFirstChatTurnInput): Promise<StartChatTurnResult>;
}
