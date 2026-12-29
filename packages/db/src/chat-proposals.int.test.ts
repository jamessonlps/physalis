import { createBrainChatScope, createList, createSpace, expectPostgresRefusal, openTestDb, PG_ERROR, type BrainChatScope, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatMessages, chatTaskProposals } from './schema/index.ts';

let testDb: TestDb;
let mine: BrainChatScope & { readonly listId: string };
let other: BrainChatScope & { readonly listId: string };

async function scopeWithList(db: TestDb['db']): Promise<BrainChatScope & { readonly listId: string }> {
  const scope = await createBrainChatScope(db);
  const space = await createSpace(db, { workspaceId: scope.workspaceId });
  const { list } = await createList(db, { workspaceId: scope.workspaceId, spaceId: space.id });
  return { ...scope, listId: list.id };
}

beforeAll(async () => {
  testDb = await openTestDb();
  mine = await scopeWithList(testDb.db);
  other = await scopeWithList(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

const db = () => testDb.db;
const { checkViolation, foreignKeyViolation, uniqueViolation } = PG_ERROR;

const accepted = (overrides: Partial<typeof chatTaskProposals.$inferInsert> = {}) => ({
  workspaceId: mine.workspaceId,
  messageId: mine.assistantMessageId,
  proposalId: randomUUID(),
  state: 'accepted',
  listId: mine.listId,
  taskIds: [mine.taskId],
  decidedByActorId: mine.actorId,
  ...overrides,
});

describe('[db:chat-proposal-composite-fk] the outcome of the task proposal', () => {
  it('[db:chat-proposal-composite-fk] the database refuses an outcome whose message, list or actor belongs to another workspace', async () => {
    await expectPostgresRefusal(db().insert(chatTaskProposals).values(accepted({ messageId: other.assistantMessageId })), {
      code: foreignKeyViolation,
      constraint: 'chat_task_proposals_message_fk',
    });
    await expectPostgresRefusal(db().insert(chatTaskProposals).values(accepted({ listId: other.listId })), {
      code: foreignKeyViolation,
      constraint: 'chat_task_proposals_list_fk',
    });
    await expectPostgresRefusal(db().insert(chatTaskProposals).values(accepted({ decidedByActorId: other.actorId })), {
      code: foreignKeyViolation,
      constraint: 'chat_task_proposals_decided_by_fk',
    });
    const [row] = await db().insert(chatTaskProposals).values(accepted()).returning();
    expect(row).toMatchObject({ state: 'accepted', listId: mine.listId, taskIds: [mine.taskId] });
    expect(row?.decidedAt).toBeInstanceOf(Date);
  });

  it('[db:chat-proposal-composite-fk] one decision per proposal; the state and the list-tasks pair follow the outcome', async () => {
    const proposalId = randomUUID();
    await db().insert(chatTaskProposals).values(accepted({ proposalId }));
    await expectPostgresRefusal(db().insert(chatTaskProposals).values(accepted({ proposalId, state: 'discarded', listId: null, taskIds: [] })), {
      code: uniqueViolation,
      constraint: 'chat_task_proposals_pk',
    });
    await db()
      .insert(chatTaskProposals)
      .values({ workspaceId: other.workspaceId, messageId: other.assistantMessageId, proposalId, state: 'discarded', listId: null, taskIds: [], decidedByActorId: other.actorId });

    const refused = [
      accepted({ state: 'pending', listId: null, taskIds: [] }),
      accepted({ listId: null }),
      accepted({ taskIds: [] }),
      accepted({ taskIds: Array.from({ length: 21 }, () => randomUUID()) }),
      accepted({ state: 'discarded' }),
      accepted({ state: 'discarded', listId: null }),
      accepted({ state: 'superseded' }),
      accepted({ state: 'superseded', listId: null }),
    ];
    for (const values of refused) {
      await expectPostgresRefusal(db().insert(chatTaskProposals).values(values), {
        code: checkViolation,
        constraint: values.state === 'pending' ? 'chat_task_proposals_state_check' : 'chat_task_proposals_outcome_check',
      });
    }
    await db()
      .insert(chatTaskProposals)
      .values(accepted({ state: 'discarded', listId: null, taskIds: [] }));
    await db()
      .insert(chatTaskProposals)
      .values(accepted({ state: 'superseded', listId: null, taskIds: [] }));
  });

  it('[db:chat-proposal-composite-fk] deleting the answer takes the outcome with it', async () => {
    const { assistantMessageId, workspaceId } = await createBrainChatScope(db()).then(async (scope) => {
      await db()
        .insert(chatTaskProposals)
        .values({ workspaceId: scope.workspaceId, messageId: scope.assistantMessageId, proposalId: randomUUID(), state: 'discarded', listId: null, taskIds: [], decidedByActorId: scope.actorId });
      return scope;
    });
    await db()
      .delete(chatMessages)
      .where(and(eq(chatMessages.workspaceId, workspaceId), eq(chatMessages.id, assistantMessageId)));
    expect(await db().select().from(chatTaskProposals).where(eq(chatTaskProposals.workspaceId, workspaceId))).toEqual([]);
  });
});
