import {
  ChatProposalDecisionResponse,
  ChatProposalId,
  ListId,
  notFound,
  type ChatAcceptProposalInput,
  type ChatProposalCreatedTask,
  type ChatProposalOutcome,
  type ChatTaskProposal,
  type ExecutionContext,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { chatMessages, chatTaskProposals, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, sql } from 'drizzle-orm';
import { parseConversationId, partsOf, type StoredChatMessage } from '../domain/chat.ts';
import {
  ACCEPT_CHAT_PROPOSAL_OPERATION,
  acceptedOutcome,
  assertFilesAvailable,
  assertUndecided,
  chosenFileIds,
  chosenTasks,
  DISCARD_CHAT_PROPOSAL_OPERATION,
  discardedOutcome,
  normalizeAcceptProposal,
  normalizeProposalTarget,
  proposalOfParts,
  proposedTaskInput,
  requireProposal,
  type ProposalTarget,
} from '../domain/chat-proposals.ts';
import { normalizeCreateTaskInput } from '../../tasks/index.ts';
import { DomainFailure, parseContext } from '../../../shared/domain/index.ts';
import { locateList } from '../../hierarchy/index.ts';
import { assertChatPerson, lockConversation, MESSAGE_COLUMNS, StoredMessage } from './chat-conversations.ts';
import { proposalOutcomesById } from './chat-proposal-outcomes.ts';
import { insertTask } from '../../tasks/index.ts';
import { downloadableFileIds, lockFilesInOrder } from '../../files/index.ts';
import { linkFileToOwner } from '../../task-content/index.ts';
import { resolveIndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, inTransaction, spanAttributes } from '../../../shared/persistence/index.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

async function undecidedProposal(tx: Transaction, ctx: ExecutionContext, target: ProposalTarget): Promise<ChatTaskProposal> {
  await lockConversation(tx, ctx, target.conversationId);
  const [message] = await tx
    .select({ parts: chatMessages.parts })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.workspaceId, ctx.workspaceId),
        eq(chatMessages.conversationItemId, target.conversationId),
        eq(chatMessages.id, target.messageId),
        eq(chatMessages.role, 'assistant'),
      ),
    );
  if (message === undefined) throw new DomainFailure(notFound('chat_message'));
  const proposal = requireProposal(partsOf(message), target.proposalId);
  const decided = await tx
    .select({ state: chatTaskProposals.state })
    .from(chatTaskProposals)
    .where(and(eq(chatTaskProposals.workspaceId, ctx.workspaceId), eq(chatTaskProposals.proposalId, target.proposalId)));
  assertUndecided(decided.length > 0);
  return proposal;
}

export function acceptChatProposalOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  proposalId: string,
  input: ChatAcceptProposalInput,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<{ response: ChatProposalDecisionResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatProposalAccept,
      operation: ACCEPT_CHAT_PROPOSAL_OPERATION,
      normalize: () => normalizeAcceptProposal(conversationId, messageId, proposalId, input),
      responseSchema: ChatProposalDecisionResponse,
      run: async (tx, ctx, request, traceId, span) => {
        const proposal = await undecidedProposal(tx, ctx, request);
        const chosen = chosenTasks(proposal, request.taskIndexes);
        const indexing = await resolveIndexingQueue(indexingSource);
        await lockWorkspaceStructure(tx, ctx.workspaceId);
        await locateList(tx, ctx.workspaceId, request.listId);
        await lockListPositions(tx, ctx.workspaceId, ListId.parse(request.listId));
        const fileIds = chosenFileIds(chosen);
        await lockFilesInOrder(tx, ctx.workspaceId, fileIds);
        assertFilesAvailable(chosen, await downloadableFileIds(tx, ctx, fileIds));
        const created: ChatProposalCreatedTask[] = [];
        for (const task of chosen) {
          const normalized = normalizeCreateTaskInput(proposedTaskInput(request.listId, task));
          const response = await insertTask(tx, ctx, normalized, { traceId, sessionId: null, indexing });
          created.push({ id: response.id, ref: response.ref, title: normalized.title });
          for (const file of task.files) {
            await linkFileToOwner(tx, ctx, { ownerId: response.id, ownerType: 'task', fileId: file.fileId, fileName: file.name, traceId, sessionId: null });
          }
        }
        await tx.insert(chatTaskProposals).values({
          workspaceId: ctx.workspaceId,
          messageId: request.messageId,
          proposalId: request.proposalId,
          state: 'accepted',
          listId: request.listId,
          taskIds: created.map((task) => task.id),
          decidedByActorId: ctx.actorId,
        });
        span.setAttribute(ATTRIBUTES.chatResultCount, created.length);
        return ChatProposalDecisionResponse.parse({ proposalId: request.proposalId, outcome: acceptedOutcome(request.listId, created) });
      },
    },
    FEATURES.chat,
  );
}

export function discardChatProposalOutcome(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  messageId: string,
  proposalId: string,
  idempotencyKey: string,
): Promise<{ response: ChatProposalDecisionResponse; replayed: boolean }> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.chatProposalDiscard,
      operation: DISCARD_CHAT_PROPOSAL_OPERATION,
      normalize: () => normalizeProposalTarget(conversationId, messageId, proposalId),
      responseSchema: ChatProposalDecisionResponse,
      run: async (tx, ctx, request) => {
        await undecidedProposal(tx, ctx, request);
        await tx.insert(chatTaskProposals).values({
          workspaceId: ctx.workspaceId,
          messageId: request.messageId,
          proposalId: request.proposalId,
          state: 'discarded',
          listId: null,
          taskIds: [],
          decidedByActorId: ctx.actorId,
        });
        return ChatProposalDecisionResponse.parse({ proposalId: request.proposalId, outcome: discardedOutcome() });
      },
    },
    FEATURES.chat,
  );
}

async function proposalHolder(tx: Transaction, workspaceId: string, conversationId: string, proposalId: string): Promise<StoredChatMessage | undefined> {
  const [row] = await tx
    .select(MESSAGE_COLUMNS)
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.workspaceId, workspaceId),
        eq(chatMessages.conversationItemId, conversationId),
        eq(chatMessages.role, 'assistant'),
        sql`${chatMessages.parts} @> ${JSON.stringify([{ type: 'task_proposal', proposalId }])}::jsonb`,
      ),
    );
  return row === undefined ? undefined : StoredMessage.parse(row);
}

export async function supersedeReplacedProposal(tx: Transaction, ctx: ExecutionContext, conversationId: string, answerId: string, replaces: string): Promise<boolean> {
  const holder = await proposalHolder(tx, ctx.workspaceId, conversationId, replaces);
  if (holder === undefined || holder.id === answerId) return false;
  const inserted = await tx
    .insert(chatTaskProposals)
    .values({ workspaceId: ctx.workspaceId, messageId: holder.id, proposalId: replaces, state: 'superseded', listId: null, taskIds: [], decidedByActorId: ctx.actorId })
    .onConflictDoNothing()
    .returning({ proposalId: chatTaskProposals.proposalId });
  return inserted.length > 0;
}

export function chatProposalStatus(
  db: Database,
  context: ExecutionContextInput,
  conversationId: string,
  proposalId: string,
): Promise<{ readonly proposal: ChatTaskProposal; readonly outcome: ChatProposalOutcome | null } | null> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.chatConversationRead, spanAttributes(ctx, FEATURES.chat), async () => {
    const id = parseConversationId(conversationId);
    const parsed = ChatProposalId.safeParse(proposalId);
    if (!parsed.success) return null;
    return inTransaction(db, async (tx) => {
      await assertChatPerson(tx, ctx);
      await lockConversation(tx, ctx, id, false);
      const holder = await proposalHolder(tx, ctx.workspaceId, id, parsed.data);
      const proposal = holder === undefined ? null : proposalOfParts(partsOf(holder));
      if (proposal === null) return null;
      const outcome = (await proposalOutcomesById(tx, ctx.workspaceId, [proposal.proposalId])).get(proposal.proposalId) ?? null;
      return { proposal, outcome };
    });
  });
}
