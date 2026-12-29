import type { Database } from '@physalis/db';
import {
  createAiBudget,
  createChatConversation,
  createChatRating,
  createEmbeddingSpace,
  insertAiUsageRow,
  insertChatMessage,
} from './brain-chat-factories.ts';
import { createAgentActor, createList, createSpace, createUserActor, createWorkspace } from './factories.ts';
import { insertItemRow, insertTaskRow } from './rows.ts';

export interface BrainChatScope {
  readonly workspaceId: string;
  readonly actorId: string;
  readonly agentId: string;
  readonly taskId: string;
  readonly spaceId: string;
  readonly budgetProvider: string;
  readonly budgetDay: string;
  readonly usageId: string;
  readonly conversationId: string;
  readonly bareChatItemId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly ratingId: string;
}

export async function createBrainChatScope(db: Database): Promise<BrainChatScope> {
  const workspace = await createWorkspace(db);
  const workspaceId = workspace.id;
  const { actor } = await createUserActor(db, { workspaceId });
  const agent = await createAgentActor(db, { workspaceId });
  const space = await createSpace(db, { workspaceId });
  const { list, notStarted } = await createList(db, { workspaceId, spaceId: space.id });
  const { item: task } = await insertTaskRow(db, { workspaceId, authorActorId: actor.id, listId: list.id, statusId: notStarted.id });
  const embeddingSpace = await createEmbeddingSpace(db, { workspaceId });
  const budget = await createAiBudget(db, { workspaceId });
  const usage = await insertAiUsageRow(db, { workspaceId, provider: budget.provider, day: budget.day });
  const { item: conversation } = await createChatConversation(db, { workspaceId, authorActorId: actor.id });
  const bareChat = await insertItemRow(db, { workspaceId, authorActorId: actor.id, type: 'chat' });
  const userMessage = await insertChatMessage(db, { workspaceId, conversationItemId: conversation.id, authorActorId: actor.id });
  const assistantMessage = await insertChatMessage(db, { workspaceId, conversationItemId: conversation.id, role: 'assistant' });
  const rating = await createChatRating(db, { workspaceId, messageId: assistantMessage.id, actorId: actor.id });
  return {
    workspaceId,
    actorId: actor.id,
    agentId: agent.id,
    taskId: task.id,
    spaceId: embeddingSpace.id,
    budgetProvider: budget.provider,
    budgetDay: budget.day,
    usageId: usage.id,
    conversationId: conversation.id,
    bareChatItemId: bareChat.id,
    userMessageId: userMessage.id,
    assistantMessageId: assistantMessage.id,
    ratingId: rating.id,
  };
}
