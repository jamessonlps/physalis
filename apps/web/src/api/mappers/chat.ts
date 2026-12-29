import {
  ChatConversationSummary as ApiConversationSummary,
  type ChatFeedbackReason as ApiFeedbackReason,
  type ChatFeedback as ApiFeedback,
  type ChatContextItem as ApiContextItem,
  type ChatTaskCard,
  type ChatCitation as ApiCitation,
  type ChatToolCall as ApiToolCall,
  type ChatProposalOutcome,
  type ChatTaskProposalOutput,
  type ChatTaskEdit,
  type ChatDocAction,
  type ChatDocEdit,
  type ChatStructureAction,
  type ChatMessageOutput,
  type AiProviderInfo,
} from '@physalis/contracts';
import {
  aiUnavailableText,
  type ChatFeedbackReason,
  type ChatFeedback,
  type ChatContextItem,
  type ChatTaskItem,
  type ChatCitation,
  type ChatToolCall,
  type ChatProposalOutcome as ChatProposalOutcomeItem,
  type ChatTaskProposalItem,
  type ChatTaskEditItem,
  type ChatDocActionItem,
  type ChatDocEditItem,
  type ChatStructureActionItem,
  type ChatMessageData,
  type ChatConversationSummary,
  type ChatProvider,
} from '@physalis/ui';

import { fileContentPath } from './attachments';
import { toStatusGroup } from './hierarchy';
import { toPriority } from './tasks';

const REASON_FROM_API: Record<ApiFeedbackReason, ChatFeedbackReason> = {
  not_found: 'not-found',
  wrong_source: 'wrong-source',
  missing_context: 'missing-context',
  wrong_reasoning: 'wrong-reasoning',
  outdated: 'outdated',
  other: 'other',
};

export function toFeedbackReason(reason: ApiFeedbackReason): ChatFeedbackReason {
  return REASON_FROM_API[reason];
}

export function feedbackOf(feedback: ApiFeedback | null): ChatFeedback | null {
  if (feedback === null) return null;
  return {
    rating: feedback.rating,
    ...(feedback.reason === null ? {} : { reason: toFeedbackReason(feedback.reason) }),
    ...(feedback.note === null ? {} : { note: feedback.note }),
  };
}

export function contextItemOf(item: ApiContextItem): ChatContextItem {
  return { kind: item.kind, id: item.id, label: item.label, ...(item.hint === null ? {} : { hint: item.hint }) };
}

export function taskItemOf(card: ChatTaskCard): ChatTaskItem {
  return {
    ref: card.ref,
    title: card.title,
    statusName: card.statusName,
    statusGroup: toStatusGroup(card.statusGroup),
    ...(card.priority === null ? {} : { priority: toPriority(card.priority) }),
    ...(card.assigneeName === null ? {} : { assigneeName: card.assigneeName }),
    ...(card.dueDate === null ? {} : { dueDate: card.dueDate }),
  };
}

export interface ChatPlace {
  workspaceId: string;
  baseUrl?: string;
}

function citationOf({ where, fileId, ...citation }: ApiCitation, place: ChatPlace): ChatCitation {
  return {
    ...citation,
    ...(where === null ? {} : { where }),
    ...(citation.kind === 'file' && fileId !== null ? { downloadUrl: fileContentPath(place.workspaceId, fileId, place.baseUrl) } : {}),
  };
}

export function chatToolCallOf(call: ApiToolCall): ChatToolCall {
  return {
    id: call.id,
    kind: call.kind,
    label: call.label,
    status: call.status,
    ...(call.resultCount === null ? {} : { resultCount: call.resultCount }),
  };
}

export function proposalOutcomeOf(outcome: ChatProposalOutcome): ChatProposalOutcomeItem {
  return { state: outcome.state, listId: outcome.listId, tasks: outcome.tasks.map((task) => ({ id: task.id, ref: task.ref, title: task.title })) };
}

export function proposalOf(proposal: ChatTaskProposalOutput): ChatTaskProposalItem {
  return {
    proposalId: proposal.proposalId,
    listId: proposal.listId,
    tasks: proposal.tasks.map((task) => ({
      title: task.title,
      description: task.description,
      dueDate: task.dueDate,
      priority: task.priority,
      files: task.files.map((file) => ({ ref: file.ref, name: file.name })),
    })),
    replaces: proposal.replaces !== null,
    outcome: proposal.outcome === null ? null : proposalOutcomeOf(proposal.outcome),
  };
}

export function chatTaskEditOf(edit: ChatTaskEdit): ChatTaskEditItem {
  return {
    editId: edit.editId,
    taskId: edit.taskId,
    ref: edit.ref,
    title: edit.title,
    changes: edit.changes.map((change) => ({ field: change.field, label: change.label, before: change.before, after: change.after })),
    state: edit.state,
  };
}

export function chatDocActionOf(action: ChatDocAction): ChatDocActionItem {
  return {
    actionId: action.actionId,
    docId: action.docId,
    ref: action.ref,
    title: action.title,
    action: action.action,
    state: action.state,
    docState: action.docState,
  };
}

export function chatDocEditOf(edit: ChatDocEdit): ChatDocEditItem {
  return {
    editId: edit.editId,
    docId: edit.docId,
    ref: edit.ref,
    title: edit.title,
    docState: edit.docState,
    edit: edit.edit.status === 'failed' ? { status: 'failed', code: edit.edit.code } : { status: edit.edit.status },
    undo:
      edit.undo === null
        ? null
        : edit.undo.status === 'failed'
          ? { status: 'failed', code: edit.undo.code, restored: edit.undo.restored, kept: edit.undo.kept }
          : { status: edit.undo.status, restored: edit.undo.restored, kept: edit.undo.kept },
  };
}

export function chatStructureActionOf(action: ChatStructureAction): ChatStructureActionItem {
  return {
    actionId: action.actionId,
    action: action.action,
    nodeKind: action.nodeKind,
    nodeId: action.nodeId,
    ref: action.ref,
    name: action.name,
    from: action.from === null ? null : [...action.from],
    to: action.to === null ? null : [...action.to],
    reordered: action.reordered,
    state: action.state,
    nodeState: action.nodeState,
  };
}

export function chatMessageOf(message: ChatMessageOutput, place: ChatPlace): ChatMessageData {
  const status = message.status ?? undefined;
  const modelName = message.modelName ?? message.model;
  return {
    id: message.id,
    role: message.role,
    markdown: message.markdown,
    createdAt: message.createdAt,
    ...(status === undefined ? {} : { status }),
    ...(message.context === undefined ? {} : { context: message.context.map(contextItemOf) }),
    ...(message.toolCalls === undefined
      ? {}
      : {
          toolCalls: message.toolCalls.map(chatToolCallOf),
        }),
    ...(message.citations === undefined ? {} : { citations: message.citations.map((citation) => citationOf(citation, place)) }),
    ...(message.tasks === undefined ? {} : { tasks: message.tasks.map(taskItemOf) }),
    ...(message.proposal === undefined ? {} : { proposal: proposalOf(message.proposal) }),
    ...(message.edits === undefined ? {} : { edits: message.edits.map(chatTaskEditOf) }),
    ...(message.docActions === undefined ? {} : { docActions: message.docActions.map(chatDocActionOf) }),
    ...(message.docEdits === undefined ? {} : { docEdits: message.docEdits.map(chatDocEditOf) }),
    ...(message.structureActions === undefined ? {} : { structureActions: message.structureActions.map(chatStructureActionOf) }),
    ...(message.unsupportedClaims === undefined || message.unsupportedClaims === 0 ? {} : { unsupportedClaims: message.unsupportedClaims }),
    ...(modelName === undefined ? {} : { model: modelName }),
    ...(message.role === 'assistant' ? { feedback: feedbackOf(message.feedback) } : {}),
  };
}

export function conversationSummaryOf(summary: ApiConversationSummary): ChatConversationSummary {
  return { id: summary.id, title: summary.title, updatedAt: summary.updatedAt, preview: summary.preview };
}

export function chatProvidersOf(providers: readonly AiProviderInfo[]): ChatProvider[] {
  return providers.flatMap((provider) => {
    const models = provider.models.filter((model) => model.purpose === 'chat').map((model) => ({ id: model.id, name: model.name, description: model.description }));
    if (models.length === 0) return [];
    return [
      {
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        models,
        ...(provider.unavailable === null ? {} : { unavailable: aiUnavailableText(provider.unavailable) }),
      },
    ];
  });
}
