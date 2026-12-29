import {
  CHAT_PROPOSAL_DECIDED,
  CHAT_PROPOSAL_FILE_UNAVAILABLE,
  CHAT_PROPOSAL_INDEX_OUT_OF_RANGE,
  ChatAcceptProposalInput,
  ChatProposalId,
  ChatProposalOutcome,
  notFound,
  validation,
  type ChatPart,
  type ChatProposalCreatedTask,
  type ChatProposalFile,
  type ChatProposedTask,
  type ChatTaskProposal,
  type CreateTaskInput,
} from '@physalis/contracts';
import { parseChatMessageId, parseConversationId } from './chat.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

export const ACCEPT_CHAT_PROPOSAL_OPERATION = 'accept_chat_proposal';
export const DISCARD_CHAT_PROPOSAL_OPERATION = 'discard_chat_proposal';

export type ProposalTarget = {
  readonly conversationId: string;
  readonly messageId: string;
  readonly proposalId: string;
};

export type NormalizedAcceptProposal = ProposalTarget & {
  readonly listId: string;
  readonly taskIndexes: readonly number[];
};

export function normalizeProposalTarget(conversationId: string, messageId: string, proposalId: string): ProposalTarget {
  return {
    conversationId: parseConversationId(conversationId),
    messageId: parseChatMessageId(messageId),
    proposalId: parseOrFail(ChatProposalId, proposalId, ['proposalId']),
  };
}

export function normalizeAcceptProposal(conversationId: string, messageId: string, proposalId: string, input: ChatAcceptProposalInput): NormalizedAcceptProposal {
  const target = normalizeProposalTarget(conversationId, messageId, proposalId);
  const parsed = parseOrFail(ChatAcceptProposalInput, input);
  return { ...target, listId: parsed.listId, taskIndexes: [...parsed.taskIndexes].sort((a, b) => a - b) };
}

export function proposalIn(parts: readonly ChatPart[], proposalId: string): ChatTaskProposal | null {
  for (const part of parts) {
    if (part.type === 'task_proposal' && part.proposalId === proposalId) return proposalOfPart(part);
  }
  return null;
}

function proposalOfPart(part: Extract<ChatPart, { readonly type: 'task_proposal' }>): ChatTaskProposal {
  return { proposalId: part.proposalId, listId: part.listId, tasks: part.tasks, replaces: part.replaces };
}

export function proposalOfParts(parts: readonly ChatPart[]): ChatTaskProposal | null {
  const part = parts.find((candidate) => candidate.type === 'task_proposal');
  return part === undefined ? null : proposalOfPart(part);
}

export function withoutReplacement(parts: readonly ChatPart[]): ChatPart[] {
  return parts.map((part) => (part.type === 'task_proposal' ? { ...part, replaces: null } : part));
}

export function requireProposal(parts: readonly ChatPart[], proposalId: string): ChatTaskProposal {
  const proposal = proposalIn(parts, proposalId);
  if (proposal === null) throw new DomainFailure(notFound('chat_message'));
  return proposal;
}

export function assertUndecided(decided: boolean): void {
  if (decided) throw new DomainFailure(validation([{ path: ['proposalId'], code: CHAT_PROPOSAL_DECIDED }]));
}

export function chosenTasks(proposal: ChatTaskProposal, taskIndexes: readonly number[]): ChatProposedTask[] {
  return taskIndexes.map((index, position) => {
    const task = proposal.tasks[index];
    if (task === undefined) throw new DomainFailure(validation([{ path: ['taskIndexes', position], code: CHAT_PROPOSAL_INDEX_OUT_OF_RANGE }]));
    return task;
  });
}

export function chosenFileIds(tasks: readonly ChatProposedTask[]): string[] {
  return [...new Set(tasks.flatMap((task) => task.files.map((file) => file.fileId)))].sort();
}

export function assertFilesAvailable(tasks: readonly ChatProposedTask[], available: ReadonlySet<string>): void {
  const issues = tasks.flatMap((task, position) =>
    task.files.some((file) => !available.has(file.fileId)) ? [{ path: ['taskIndexes', position], code: CHAT_PROPOSAL_FILE_UNAVAILABLE }] : [],
  );
  if (issues.length > 0) throw new DomainFailure(validation(issues));
}

export function proposedTaskInput(listId: string, task: ChatProposedTask): CreateTaskInput {
  return { listId, title: task.title, descriptionMd: task.description, dueDate: task.dueDate, priority: task.priority };
}

export function acceptedOutcome(listId: string, tasks: readonly ChatProposalCreatedTask[]): ChatProposalOutcome {
  return ChatProposalOutcome.parse({ state: 'accepted', listId, tasks });
}

export function discardedOutcome(): ChatProposalOutcome {
  return ChatProposalOutcome.parse({ state: 'discarded', listId: null, tasks: [] });
}

export function supersededOutcome(): ChatProposalOutcome {
  return ChatProposalOutcome.parse({ state: 'superseded', listId: null, tasks: [] });
}

function fileList(files: readonly ChatProposalFile[]): string {
  return files.length === 0 ? '' : ` (files: ${files.map((file) => `${file.ref} ${file.name}`).join(', ')})`;
}

function proposedLines(proposal: ChatTaskProposal): string {
  return proposal.tasks.map((task, index) => `${String(index + 1)}. ${task.title}${fileList(task.files)}`).join('; ');
}

export function proposalHistoryNote(proposal: ChatTaskProposal, outcome: ChatProposalOutcome | null): string {
  const head = `[Brain proposal ${proposal.proposalId}`;
  if (outcome === null) return `${head}, pending (the person has not accepted or discarded it yet): ${proposedLines(proposal)}.]`;
  if (outcome.state === 'accepted') {
    const created = outcome.tasks.length === 0 ? 'the created tasks no longer exist' : outcome.tasks.map((task) => `${task.ref} ${task.title}`).join('; ');
    const files = proposal.tasks.some((task) => task.files.length > 0) ? ', with the proposed files attached to the accepted tasks' : '';
    return `${head}, accepted by the person${files}: ${created}.]`;
  }
  if (outcome.state === 'discarded') return `${head}, discarded by the person: ${proposedLines(proposal)}.]`;
  return `${head}, replaced by a newer proposal: ${proposedLines(proposal)}.]`;
}
