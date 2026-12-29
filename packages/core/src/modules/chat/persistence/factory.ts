import { decideGoldenCandidateOutcome, listGoldenReview } from './golden-review.ts';
import { createConversationOutcome, deleteConversationOutcome, getConversation, listConversations, renameConversationOutcome } from './chat-conversations.ts';
import { checkChatTurn, finishChatTurn, startChatTurn, startFirstChatTurn } from './chat-turns.ts';
import { rateChatMessageOutcome, unrateChatMessageOutcome } from './chat-ratings.ts';
import { chatProposalFiles, chatProposalList, describeChatSources, expandChatContext, listChatContextOptions, listChatTasks, readChatSource } from './chat-sources.ts';
import { acceptChatProposalOutcome, chatProposalStatus, discardChatProposalOutcome } from './chat-proposals.ts';
import { applyChatDocEdit, applyChatTaskAttach, applyChatTaskEdit, undoChatTaskEdit } from './chat-edits.ts';
import { applyChatDocAction, listChatDocs, undoChatDocAction } from './chat-doc-actions.ts';
import { applyChatDocLink, applyChatDocUnlink } from './chat-doc-links.ts';
import { undoChatDocEdit } from './chat-doc-edit-undo.ts';
import { exportChatConversation } from './chat-export.ts';
import { listChatHierarchy } from './chat-hierarchy.ts';
import { applyChatStructureAction, undoChatStructureAction } from './chat-structure-actions.ts';
import { getChatUsage } from './chat-usage.ts';
import type { ChatCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createChatCore({ db, indexing, jobQueue }: Pick<CoreDeps, 'db' | 'indexing' | 'jobQueue'>): ChatCore {
  return {
    listGoldenReview: (context, input) => listGoldenReview(db, context, input),
    decideGoldenCandidate: (context, candidateId, input, idempotencyKey) => decideGoldenCandidateOutcome(db, context, candidateId, input, idempotencyKey),
    listConversations: (context, input) => listConversations(db, context, input),
    createConversation: (context, input, idempotencyKey) => createConversationOutcome(db, context, input, idempotencyKey),
    getConversation: (context, conversationId, input) => getConversation(db, context, conversationId, input),
    renameConversation: (context, conversationId, input, idempotencyKey) => renameConversationOutcome(db, context, conversationId, input, idempotencyKey),
    deleteConversation: (context, conversationId, idempotencyKey) => deleteConversationOutcome(db, context, conversationId, idempotencyKey),
    startChatTurn: (context, conversationId, input) => startChatTurn(db, context, conversationId, input),
    checkChatTurn: (context, conversationId, input, runningAnswerId) => checkChatTurn(db, context, conversationId, input, runningAnswerId),
    finishChatTurn: (context, conversationId, answerId, input) => finishChatTurn(db, context, conversationId, answerId, input),
    rateChatMessage: (context, conversationId, messageId, input, idempotencyKey) => rateChatMessageOutcome(db, context, conversationId, messageId, input, idempotencyKey),
    unrateChatMessage: (context, conversationId, messageId, idempotencyKey) => unrateChatMessageOutcome(db, context, conversationId, messageId, idempotencyKey),
    chatProposalList: (context, listId) => chatProposalList(db, context, listId),
    chatProposalFiles: (context, refs, options) => chatProposalFiles(db, context, refs, options),
    chatProposalStatus: (context, conversationId, proposalId) => chatProposalStatus(db, context, conversationId, proposalId),
    acceptChatProposal: (context, conversationId, messageId, proposalId, input, idempotencyKey) =>
      acceptChatProposalOutcome(db, context, conversationId, messageId, proposalId, input, idempotencyKey, indexing),
    discardChatProposal: (context, conversationId, messageId, proposalId, idempotencyKey) => discardChatProposalOutcome(db, context, conversationId, messageId, proposalId, idempotencyKey),
    applyChatTaskEdit: (context, target, input, options) => applyChatTaskEdit(db, context, target, input, options, indexing),
    applyChatTaskAttach: (context, target, input, options) => applyChatTaskAttach(db, context, target, input, options),
    applyChatDocEdit: (context, target, input, options) => applyChatDocEdit(db, jobQueue, context, target, input, options),
    applyChatDocLink: (context, target, input, options) => applyChatDocLink(db, context, target, input, options),
    applyChatDocUnlink: (context, target, input, options) => applyChatDocUnlink(db, context, target, input, options),
    undoChatTaskEdit: (context, conversationId, messageId, editId, idempotencyKey) => undoChatTaskEdit(db, context, conversationId, messageId, editId, idempotencyKey, indexing),
    applyChatDocAction: (context, target, input, options) => applyChatDocAction(db, jobQueue, context, target, input, options, indexing),
    undoChatDocAction: (context, conversationId, messageId, actionId, idempotencyKey) => undoChatDocAction(db, jobQueue, context, conversationId, messageId, actionId, idempotencyKey, indexing),
    undoChatDocEdit: (context, conversationId, messageId, editId, idempotencyKey) => undoChatDocEdit(db, jobQueue, context, conversationId, messageId, editId, idempotencyKey),
    listChatDocs: (context, input, options) => listChatDocs(db, context, input, options),
    applyChatStructureAction: (context, target, request, options) => applyChatStructureAction(db, context, target, request, options, indexing),
    undoChatStructureAction: (context, conversationId, messageId, actionId, idempotencyKey) =>
      undoChatStructureAction(db, context, conversationId, messageId, actionId, idempotencyKey, indexing),
    listChatHierarchy: (context, options) => listChatHierarchy(db, context, options),
    exportChatConversation: (context, conversationId, input, options) => exportChatConversation(db, context, conversationId, input, options),
    getChatUsage: (context, conversationId, catalog) => getChatUsage(db, context, conversationId, catalog),
    readChatSource: (context, ref, options) => readChatSource(db, context, ref, options),
    describeChatSources: (context, refs, options) => describeChatSources(db, context, refs, options),
    listChatTasks: (context, input, options) => listChatTasks(db, context, input, options),
    expandChatContext: (context, ref, depth, options) => expandChatContext(db, context, ref, depth, options),
    listChatContextOptions: (context, input) => listChatContextOptions(db, context, input),
    startFirstChatTurn: (context, input) => startFirstChatTurn(db, context, input),
  };
}
