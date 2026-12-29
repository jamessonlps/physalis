import type {
  ChatConversationSummary,
  ChatMessageOutput,
  ChatProposalDecisionResponse,
  ChatRatingResponse,
  ChatUndoEditResponse,
  DeleteConversationResponse,
  GoldenDecisionResponse,
  ChatUndoDocActionResponse,
  ChatUndoDocEditResponse,
  ChatUndoStructureActionResponse,
} from '@physalis/contracts';

export interface ChatConversationResult {
  readonly response: ChatConversationSummary;
  readonly replayed: boolean;
}

export interface DeleteConversationResult {
  readonly response: DeleteConversationResponse;
  readonly replayed: boolean;
}

export interface GoldenDecisionResult {
  readonly response: GoldenDecisionResponse;
  readonly replayed: boolean;
}

export interface ChatProposalDecisionResult {
  readonly response: ChatProposalDecisionResponse;
  readonly replayed: boolean;
}

export interface ChatUndoEditResult {
  readonly response: ChatUndoEditResponse;
  readonly replayed: boolean;
}

export interface ChatUndoDocActionResult {
  readonly response: ChatUndoDocActionResponse;
  readonly replayed: boolean;
}

export interface ChatUndoDocEditResult {
  readonly response: ChatUndoDocEditResponse;
  readonly replayed: boolean;
}

export interface ChatRatingResult {
  readonly response: ChatRatingResponse;
  readonly replayed: boolean;
}

export interface FinishChatTurnResult {
  readonly changed: boolean;
  readonly message: ChatMessageOutput;
}

export interface ChatUndoStructureActionResult {
  readonly response: ChatUndoStructureActionResponse;
  readonly replayed: boolean;
}
