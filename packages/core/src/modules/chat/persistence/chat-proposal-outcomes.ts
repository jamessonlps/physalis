import { ChatProposalOutcome, type ChatMessageOutput, type ChatTaskProposal } from '@physalis/contracts';
import { chatTaskProposals, items } from '@physalis/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { partsOf, type StoredChatMessage } from '../domain/chat.ts';
import { proposalHistoryNote, proposalOfParts } from '../domain/chat-proposals.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const OutcomeRow = z.object({ proposalId: z.uuid(), state: z.string(), listId: z.uuid().nullable(), taskIds: z.array(z.uuid()) });
const CreatedRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string() });

export function proposalOutcomes(tx: Transaction, workspaceId: string, outputs: readonly ChatMessageOutput[]): Promise<Map<string, ChatProposalOutcome>> {
  return proposalOutcomesById(
    tx,
    workspaceId,
    outputs.flatMap((output) => (output.proposal === undefined ? [] : [output.proposal.proposalId])),
  );
}

export async function proposalOutcomesById(tx: Transaction, workspaceId: string, proposalIds: readonly string[]): Promise<Map<string, ChatProposalOutcome>> {
  if (proposalIds.length === 0) return new Map();
  const rows = (
    await tx
      .select({ proposalId: chatTaskProposals.proposalId, state: chatTaskProposals.state, listId: chatTaskProposals.listId, taskIds: chatTaskProposals.taskIds })
      .from(chatTaskProposals)
      .where(and(eq(chatTaskProposals.workspaceId, workspaceId), inArray(chatTaskProposals.proposalId, [...proposalIds])))
  ).map((row) => OutcomeRow.parse(row));
  const taskIds = rows.flatMap((row) => row.taskIds);
  const created =
    taskIds.length === 0
      ? new Map<string, z.infer<typeof CreatedRow>>()
      : new Map(
          (
            await tx
              .select({ id: items.id, ref: items.ref, title: items.title })
              .from(items)
              .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, taskIds), eq(items.type, 'task'), isNull(items.deletedAt)))
          ).map((row) => {
            const task = CreatedRow.parse(row);
            return [task.id, task] as const;
          }),
        );
  return new Map(
    rows.map((row) => [
      row.proposalId,
      ChatProposalOutcome.parse({
        state: row.state,
        listId: row.listId,
        tasks: row.taskIds.map((id) => created.get(id)).filter((task) => task !== undefined),
      }),
    ]),
  );
}

export async function proposalNotes(tx: Transaction, workspaceId: string, messages: readonly StoredChatMessage[]): Promise<Map<string, string>> {
  const proposals = messages.flatMap((message): [string, ChatTaskProposal][] => {
    if (message.role !== 'assistant') return [];
    const proposal = proposalOfParts(partsOf(message));
    return proposal === null ? [] : [[message.id, proposal]];
  });
  const outcomes = await proposalOutcomesById(
    tx,
    workspaceId,
    proposals.map(([, proposal]) => proposal.proposalId),
  );
  return new Map(proposals.map(([messageId, proposal]) => [messageId, proposalHistoryNote(proposal, outcomes.get(proposal.proposalId) ?? null)]));
}
