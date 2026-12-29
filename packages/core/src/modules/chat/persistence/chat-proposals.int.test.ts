import { FileRef, type ChatPart, type ChatProposalFile, type ChatProposedTask } from '@physalis/contracts';
import { activity, attachments, chatTaskProposals, files, items, lists, spaces, tasks } from '@physalis/db';
import {
  createChatConversation,
  createCoreFixture,
  createList,
  createSpace,
  createUserActor,
  domainErrorOf,
  insertChatMessage,
  insertFileRow,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the proposal');
});

const key = () => randomUUID();
const validationOf = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });

const PROPOSED: ChatProposedTask[] = [
  { title: 'Review the contract', description: 'Read the clauses of the penalty', dueDate: '2026-11-27', priority: 'high', files: [] },
  { title: 'Call the client', description: null, dueDate: null, priority: null, files: [] },
  { title: 'Send the proposal', description: null, dueDate: '2026-12-01', priority: 'urgent', files: [] },
];

interface Proposal {
  readonly conversationId: string;
  readonly messageId: string;
  readonly proposalId: string;
}

async function proposal(listId: string | null = fx.listId, proposed: ChatProposedTask[] = PROPOSED): Promise<Proposal> {
  const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Plan ahead the week' });
  await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'create tasks' }] });
  const proposalId = randomUUID();
  const parts: ChatPart[] = [
    { type: 'text', text: 'I proposed 3 tasks.' },
    { type: 'task_proposal', proposalId, listId, tasks: proposed, replaces: null },
  ];
  const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', parts });
  return { conversationId: item.id, messageId: answer.id, proposalId };
}

async function otherList(): Promise<{ readonly listId: string; readonly spaceId: string }> {
  const space = await createSpace(testDb.db, { workspaceId: fx.workspaceId });
  const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: space.id });
  return { listId: list.id, spaceId: space.id };
}

async function tasksIn(listId: string) {
  return testDb.db
    .select({ id: tasks.itemId, title: items.title, ref: items.ref, description: tasks.descriptionMd, dueDate: tasks.dueDate, priority: tasks.priority, author: items.authorActorId })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, fx.workspaceId), eq(tasks.listId, listId)))
    .orderBy(tasks.position);
}

async function taskCount(): Promise<number> {
  const [row] = await testDb.db.select({ n: sql<number>`count(*)::int` }).from(tasks).where(eq(tasks.workspaceId, fx.workspaceId));
  return row?.n ?? 0;
}

async function outcomeRows() {
  return testDb.db.select().from(chatTaskProposals).where(eq(chatTaskProposals.workspaceId, fx.workspaceId));
}

describe('[core:chat-proposal-accept] accepting the task proposal', () => {
  it('[core:chat-proposal-accept] creates only the chosen tasks, in the chosen list, in the order of the proposal and with the person as author; the read brings the outcome with the refs; repeating the key does not duplicate', async () => {
    const target = await proposal();
    const chosen = await otherList();
    const acceptKey = key();

    const accepted = await core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId: chosen.listId, taskIndexes: [2, 0] }, acceptKey);

    expect(accepted.replayed).toBe(false);
    const created = await tasksIn(chosen.listId);
    expect(created.map((task) => [task.title, task.description, task.dueDate, task.priority, task.author])).toEqual([
      ['Review the contract', 'Read the clauses of the penalty', '2026-11-27', 'high', fx.actorId],
      ['Send the proposal', '', '2026-12-01', 'urgent', fx.actorId],
    ]);
    expect(await tasksIn(fx.listId)).toEqual([]);
    expect(accepted.response).toEqual({
      proposalId: target.proposalId,
      outcome: { state: 'accepted', listId: chosen.listId, tasks: created.map((task) => ({ id: task.id, ref: task.ref, title: task.title })) },
    });
    const created_activity = await testDb.db
      .select({ operation: activity.operation, actorId: activity.actorId, itemId: activity.itemId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), inArray(activity.itemId, created.map((task) => task.id))));
    expect(created_activity).toHaveLength(2);
    for (const row of created_activity) expect(row).toMatchObject({ operation: 'create_task', actorId: fx.actorId });
    expect(await outcomeRows()).toEqual([
      expect.objectContaining({ messageId: target.messageId, proposalId: target.proposalId, state: 'accepted', listId: chosen.listId, taskIds: created.map((task) => task.id), decidedByActorId: fx.actorId }),
    ]);

    await testDb.db.update(items).set({ title: 'Review the new contract' }).where(eq(items.id, created[0]?.id ?? ''));
    const read = await core.getConversation(fx.ctx, target.conversationId, {});
    const answer = read.messages.find((message) => message.id === target.messageId);
    expect(answer?.proposal).toEqual({
      proposalId: target.proposalId,
      listId: fx.listId,
      tasks: PROPOSED,
      replaces: null,
      outcome: {
        state: 'accepted',
        listId: chosen.listId,
        tasks: [
          { id: created[0]?.id, ref: created[0]?.ref, title: 'Review the new contract' },
          { id: created[1]?.id, ref: created[1]?.ref, title: 'Send the proposal' },
        ],
      },
    });
    expect(read.messages.find((message) => message.role === 'user')?.proposal).toBeUndefined();
    const { item: plain } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'No proposal' });
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: plain.id, role: 'assistant', parts: [{ type: 'text', text: 'Oi' }] });
    expect((await core.getConversation(fx.ctx, plain.id, {})).messages.map((message) => message.proposal)).toEqual([undefined]);

    const again = await core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId: chosen.listId, taskIndexes: [2, 0] }, acceptKey);
    expect(again).toEqual({ response: accepted.response, replayed: true });
    expect(await taskCount()).toBe(2);
    expect(await outcomeRows()).toHaveLength(1);
  });

  it('[core:chat-proposal-accept] in a single transaction: an index outside the proposal, an archived list or one from another workspace create nothing and write no outcome; the "Local only" list applies', async () => {
    const target = await proposal(null, PROPOSED.slice(0, 2));
    const accept = (listId: string, taskIndexes: number[]) => core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId, taskIndexes }, key());

    expect(await domainErrorOf(accept(fx.listId, [0, 2]))).toEqual(validationOf(['taskIndexes', 1], 'index_out_of_range'));
    const foreign = await createCoreFixture(testDb.db, 'Foreign workspace of the proposal');
    expect(await domainErrorOf(accept(foreign.listId, [0]))).toEqual({ kind: 'not_found', resource: 'list' });
    const archived = await otherList();
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, archived.listId));
    expect(await domainErrorOf(accept(archived.listId, [0, 1]))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await taskCount()).toBe(0);
    expect(await outcomeRows()).toEqual([]);

    const local = await otherList();
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, local.spaceId));
    const accepted = await accept(local.listId, [1]);
    expect(accepted.response.outcome).toMatchObject({ state: 'accepted', listId: local.listId, tasks: [{ title: 'Call the client' }] });
    expect(await taskCount()).toBe(1);
  });

  it('[core:chat-proposal-accept] the list of the proposal for the tool: one marked "Local only", archived or from another workspace is null; agent is forbidden', async () => {
    expect(await core.chatProposalList(fx.ctx, fx.listId)).toEqual({ localOnly: false });
    const local = await otherList();
    await testDb.db.update(spaces).set({ aiPolicy: 'local_only' }).where(eq(spaces.id, local.spaceId));
    expect(await core.chatProposalList(fx.ctx, local.listId)).toEqual({ localOnly: true });
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, local.listId));
    expect(await core.chatProposalList(fx.ctx, local.listId)).toBeNull();
    const foreign = await createCoreFixture(testDb.db, 'Foreign workspace of the list');
    expect(await core.chatProposalList(fx.ctx, foreign.listId)).toBeNull();
    expect(await domainErrorOf(core.chatProposalList({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, fx.listId))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:chat-proposal-decided] the decided proposal does not change', () => {
  it('[core:chat-proposal-decided] accepting or discarding the proposal already accepted gives proposal_decided, without creating anything', async () => {
    const target = await proposal();
    await core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId: fx.listId, taskIndexes: [1] }, key());
    expect(await taskCount()).toBe(1);

    expect(await domainErrorOf(core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId: fx.listId, taskIndexes: [0] }, key()))).toEqual(
      validationOf(['proposalId'], 'proposal_decided'),
    );
    expect(await domainErrorOf(core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, key()))).toEqual(validationOf(['proposalId'], 'proposal_decided'));
    expect(await taskCount()).toBe(1);
    expect(await outcomeRows()).toHaveLength(1);
  });

  it('[core:chat-proposal-decided] discarding writes the outcome without activity or task; repeating the key returns the same; afterwards, accepting or discarding gives proposal_decided', async () => {
    const target = await proposal();
    const before = await testDb.db.select({ n: sql<number>`count(*)::int` }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
    const discardKey = key();
    const discarded = await core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, discardKey);
    expect(discarded).toEqual({ replayed: false, response: { proposalId: target.proposalId, outcome: { state: 'discarded', listId: null, tasks: [] } } });
    expect(await core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, discardKey)).toEqual({ ...discarded, replayed: true });
    expect(await outcomeRows()).toEqual([expect.objectContaining({ state: 'discarded', listId: null, taskIds: [], decidedByActorId: fx.actorId })]);
    expect(await testDb.db.select({ n: sql<number>`count(*)::int` }).from(activity).where(eq(activity.workspaceId, fx.workspaceId))).toEqual(before);

    expect(await domainErrorOf(core.acceptChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, { listId: fx.listId, taskIndexes: [0] }, key()))).toEqual(
      validationOf(['proposalId'], 'proposal_decided'),
    );
    expect(await domainErrorOf(core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, key()))).toEqual(validationOf(['proposalId'], 'proposal_decided'));
    expect(await taskCount()).toBe(0);
    const read = await core.getConversation(fx.ctx, target.conversationId, {});
    expect(read.messages.find((message) => message.id === target.messageId)?.proposal?.outcome).toEqual({ state: 'discarded', listId: null, tasks: [] });
  });

  it('[core:chat-proposal-decided] the pending proposal comes out with outcome null; one that is not in the response, or the question in the place of the response, is not_found chat_message', async () => {
    const target = await proposal();
    const read = await core.getConversation(fx.ctx, target.conversationId, {});
    expect(read.messages.find((message) => message.id === target.messageId)?.proposal).toEqual({ proposalId: target.proposalId, listId: fx.listId, tasks: PROPOSED, replaces: null, outcome: null });

    const notInMessage = { kind: 'not_found', resource: 'chat_message' };
    expect(await domainErrorOf(core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, randomUUID(), key()))).toEqual(notInMessage);
    const question = read.messages.find((message) => message.role === 'user')?.id ?? '';
    expect(await domainErrorOf(core.acceptChatProposal(fx.ctx, target.conversationId, question, target.proposalId, { listId: fx.listId, taskIndexes: [0] }, key()))).toEqual(notInMessage);
    const other = await proposal();
    expect(await domainErrorOf(core.discardChatProposal(fx.ctx, target.conversationId, other.messageId, other.proposalId, key()))).toEqual(notInMessage);
    expect(await outcomeRows()).toEqual([]);
  });
});

describe('[core:chat-proposal-author-only] only the author of the conversation decides', () => {
  it('[core:chat-proposal-author-only] another person in the workspace gets not_found conversation; the agent, forbidden; nothing is created or written', async () => {
    const target = await proposal();
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const other = { workspaceId: fx.workspaceId, actorId: actor.id };
    const agent = { workspaceId: fx.workspaceId, actorId: fx.agentActorId };
    const body = { listId: fx.listId, taskIndexes: [0] };

    expect(await domainErrorOf(core.acceptChatProposal(other, target.conversationId, target.messageId, target.proposalId, body, key()))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.discardChatProposal(other, target.conversationId, target.messageId, target.proposalId, key()))).toEqual({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.acceptChatProposal(agent, target.conversationId, target.messageId, target.proposalId, body, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.discardChatProposal(agent, target.conversationId, target.messageId, target.proposalId, key()))).toEqual({ kind: 'forbidden' });
    expect(await taskCount()).toBe(0);
    expect(await outcomeRows()).toEqual([]);

    expect((await core.discardChatProposal(fx.ctx, target.conversationId, target.messageId, target.proposalId, key())).response.outcome.state).toBe('discarded');
  });
});

const CLOUD = { providerKind: 'cloud', provider: 'openai', model: 'cloud-model' } as const;
let fileSeq = 700;

async function chatFile(conversationId: string, name = 'contract.pdf', authorActorId = fx.actorId, state: 'available' | 'pending' = 'available'): Promise<ChatProposalFile> {
  const { item } = await insertFileRow(testDb.db, {
    workspaceId: fx.workspaceId,
    authorActorId,
    title: name,
    ref: `FILE-${String(++fileSeq)}`,
    state,
    ...(state === 'available' ? { availableAt: new Date() } : {}),
    sizeBytes: 512,
    sha256: 'a'.repeat(64),
  });
  await testDb.db.insert(attachments).values({ workspaceId: fx.workspaceId, ownerItemId: conversationId, ownerItemType: 'chat', fileItemId: item.id, authorActorId });
  return { fileId: item.id, ref: FileRef.parse(item.ref), name };
}

async function proposeInTurn(conversationId: string, text: string, tasksOf: ChatProposedTask[], replaces: string | null = null) {
  const turn = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text, context: [], ...CLOUD });
  if (turn.kind !== 'started') throw new Error('the turn should start');
  const proposalId = randomUUID();
  const finished = await core.finishChatTurn(fx.ctx, conversationId, turn.assistantMessageId, {
    status: 'done',
    parts: [
      { type: 'text', text: 'I proposed the tasks.' },
      { type: 'task_proposal', proposalId, listId: fx.listId, tasks: tasksOf, replaces },
    ],
    usageId: null,
    traceId: null,
    errorCode: null,
  });
  return { turn, finished, messageId: turn.assistantMessageId, proposalId };
}

async function attachmentsOf(ownerId: string) {
  return testDb.db
    .select({ fileId: attachments.fileItemId, ownerType: attachments.ownerItemType, author: attachments.authorActorId })
    .from(attachments)
    .where(and(eq(attachments.workspaceId, fx.workspaceId), eq(attachments.ownerItemId, ownerId)));
}

describe('[core:chat-proposal-files] the proposal carries the files and accepting attaches them', () => {
  it('[core:chat-proposal-files] accepting creates the chosen tasks with their files attached by the person, in the same transaction; the chat keeps its link to the shared file', async () => {
    const { response: conversation } = await core.createConversation(fx.ctx, {}, key());
    const contract = await chatFile(conversation.id, 'contract.pdf');
    const sheet = await chatFile(conversation.id, 'costs.csv');
    const proposed = await proposeInTurn(conversation.id, 'create a task with the contract', [
      { title: 'Review the contract', description: null, dueDate: null, priority: 'high', files: [contract, sheet] },
      { title: 'Notify finance', description: null, dueDate: null, priority: null, files: [contract] },
    ]);
    expect(proposed.finished.message.proposal?.tasks[0]?.files).toEqual([contract, sheet]);

    const accepted = await core.acceptChatProposal(fx.ctx, conversation.id, proposed.messageId, proposed.proposalId, { listId: fx.listId, taskIndexes: [0, 1] }, key());
    const [first, second] = accepted.response.outcome.tasks;
    if (first === undefined || second === undefined) throw new Error('two tasks');
    expect((await attachmentsOf(first.id)).map((row) => row.fileId).sort()).toEqual([contract.fileId, sheet.fileId].sort());
    expect(await attachmentsOf(second.id)).toEqual([{ fileId: contract.fileId, ownerType: 'task', author: fx.actorId }]);
    expect((await attachmentsOf(conversation.id)).map((row) => row.fileId).sort()).toEqual([contract.fileId, sheet.fileId].sort());
    const states = await testDb.db.select({ state: files.state }).from(files).where(inArray(files.itemId, [contract.fileId, sheet.fileId]));
    expect(states.map((row) => row.state)).toEqual(['available', 'available']);
    const attachActivity = await testDb.db
      .select({ itemId: activity.itemId, actorId: activity.actorId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'add_attachment')));
    expect(attachActivity).toHaveLength(3);
    for (const row of attachActivity) expect(row.actorId).toBe(fx.actorId);
    expect(new Set(attachActivity.map((row) => row.itemId))).toEqual(new Set([first.id, second.id]));
  });

  it('[core:chat-proposal-files] a file of a chosen task that is no longer available refuses the whole accept with proposal_file_unavailable; a file only in an unchosen task does not matter', async () => {
    const { response: conversation } = await core.createConversation(fx.ctx, {}, key());
    const gone = await chatFile(conversation.id, 'deleted.pdf');
    const kept = await chatFile(conversation.id, 'kept.pdf');
    const proposed = await proposeInTurn(conversation.id, 'create tasks', [
      { title: 'With the deleted one', description: null, dueDate: null, priority: null, files: [gone] },
      { title: 'With the kept one', description: null, dueDate: null, priority: null, files: [kept] },
    ]);
    await testDb.db.update(files).set({ state: 'deleted' }).where(eq(files.itemId, gone.fileId));

    const refused = await domainErrorOf(core.acceptChatProposal(fx.ctx, conversation.id, proposed.messageId, proposed.proposalId, { listId: fx.listId, taskIndexes: [0, 1] }, key()));
    expect(refused).toEqual(validationOf(['taskIndexes', 0], 'proposal_file_unavailable'));
    expect(await taskCount()).toBe(0);
    expect(await outcomeRows()).toEqual([]);

    const onlyKept = await core.acceptChatProposal(fx.ctx, conversation.id, proposed.messageId, proposed.proposalId, { listId: fx.listId, taskIndexes: [1] }, key());
    const [task] = onlyKept.response.outcome.tasks;
    expect(await attachmentsOf(task?.id ?? '')).toEqual([{ fileId: kept.fileId, ownerType: 'task', author: fx.actorId }]);
  });

  it('[core:chat-proposal-files] the tool reads only the files the person can read: the own chat file, not a pending one, not one of another person\'s conversation, not an unknown ref nor a task', async () => {
    const { response: conversation } = await core.createConversation(fx.ctx, {}, key());
    const mine = await chatFile(conversation.id, 'mine.pdf');
    const pending = await chatFile(conversation.id, 'uploading.pdf', fx.actorId, 'pending');
    const someone = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const { item: theirs } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: someone.actor.id, title: 'Unrelated' });
    const foreign = await chatFile(theirs.id, 'foreign.pdf', someone.actor.id);

    const { response: task } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Is not a file' }, key());
    const read = await core.chatProposalFiles(fx.ctx, [mine.ref, pending.ref, foreign.ref, 'FILE-999999', task.ref, mine.ref], { hideLocalOnly: true });
    expect(read).toEqual([mine]);
    expect(await core.chatProposalFiles(fx.ctx, [], { hideLocalOnly: false })).toEqual([]);
  });
});

describe('[core:chat-proposal-replace] a newer proposal replaces the pending one', () => {
  it('[core:chat-proposal-replace] the history shows the pending proposal with its id and files; the answer that replaces it supersedes it and the old card cannot be accepted', async () => {
    const { response: conversation } = await core.createConversation(fx.ctx, {}, key());
    const first = await proposeInTurn(conversation.id, 'create a task to review the contract', [{ title: 'Review the contract', description: null, dueDate: null, priority: null, files: [] }]);
    const pendingStatus = await core.chatProposalStatus(fx.ctx, conversation.id, first.proposalId);
    expect(pendingStatus?.proposal.proposalId).toBe(first.proposalId);
    expect(pendingStatus?.outcome).toBeNull();

    const contract = await chatFile(conversation.id, 'contract.pdf');
    const turn = await core.startChatTurn(fx.ctx, conversation.id, { kind: 'send', messageId: randomUUID(), text: 'add the contract on the task', context: [], ...CLOUD });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    const note = turn.history.find((entry) => entry.role === 'assistant')?.text ?? '';
    expect(note).toContain(`[Brain proposal ${first.proposalId}, pending (the person has not accepted or discarded it yet): 1. Review the contract.]`);

    const secondId = randomUUID();
    const finished = await core.finishChatTurn(fx.ctx, conversation.id, turn.assistantMessageId, {
      status: 'done',
      parts: [{ type: 'task_proposal', proposalId: secondId, listId: fx.listId, tasks: [{ title: 'Review the contract', description: null, dueDate: null, priority: null, files: [contract] }], replaces: first.proposalId }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });
    expect(finished.message.proposal).toMatchObject({ proposalId: secondId, replaces: first.proposalId, outcome: null });
    expect(await outcomeRows()).toEqual([expect.objectContaining({ messageId: first.messageId, proposalId: first.proposalId, state: 'superseded', listId: null, taskIds: [], decidedByActorId: fx.actorId })]);
    const read = await core.getConversation(fx.ctx, conversation.id, {});
    expect(read.messages.find((message) => message.id === first.messageId)?.proposal?.outcome).toEqual({ state: 'superseded', listId: null, tasks: [] });
    expect(await core.chatProposalStatus(fx.ctx, conversation.id, first.proposalId)).toMatchObject({ outcome: { state: 'superseded' } });
    expect(await domainErrorOf(core.acceptChatProposal(fx.ctx, conversation.id, first.messageId, first.proposalId, { listId: fx.listId, taskIndexes: [0] }, key()))).toEqual(
      validationOf(['proposalId'], 'proposal_decided'),
    );
    expect(await taskCount()).toBe(0);

    const third = await core.startChatTurn(fx.ctx, conversation.id, { kind: 'send', messageId: randomUUID(), text: 'ok', context: [], ...CLOUD });
    if (third.kind !== 'started') throw new Error('the turn should start');
    const notes = third.history.filter((entry) => entry.role === 'assistant').map((entry) => entry.text).join('\n');
    expect(notes).toContain(`[Brain proposal ${first.proposalId}, replaced by a newer proposal: 1. Review the contract.]`);
    expect(notes).toContain(`[Brain proposal ${secondId}, pending (the person has not accepted or discarded it yet): 1. Review the contract (files: ${contract.ref} contract.pdf).]`);
    await core.finishChatTurn(fx.ctx, conversation.id, third.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'ok' }], usageId: null, traceId: null, errorCode: null });

    const accepted = await core.acceptChatProposal(fx.ctx, conversation.id, turn.assistantMessageId, secondId, { listId: fx.listId, taskIndexes: [0] }, key());
    const created = accepted.response.outcome.tasks[0];
    expect(await attachmentsOf(created?.id ?? '')).toEqual([{ fileId: contract.fileId, ownerType: 'task', author: fx.actorId }]);
    const fourth = await core.startChatTurn(fx.ctx, conversation.id, { kind: 'send', messageId: randomUUID(), text: 'and now?', context: [], ...CLOUD });
    if (fourth.kind !== 'started') throw new Error('the turn should start');
    expect(fourth.history.map((entry) => entry.text).join('\n')).toContain(`[Brain proposal ${secondId}, accepted by the person, with the proposed files attached to the accepted tasks: ${created?.ref ?? ''} Review the contract.]`);
  });

  it('[core:chat-proposal-replace] if the person decided the old proposal while the answer ran, it stays decided and the new one stands on its own (replaces null); another person\'s conversation, a malformed id and an unknown one read as nothing', async () => {
    const { response: conversation } = await core.createConversation(fx.ctx, {}, key());
    const first = await proposeInTurn(conversation.id, 'create a task', [{ title: 'One item', description: null, dueDate: null, priority: null, files: [] }]);
    const turn = await core.startChatTurn(fx.ctx, conversation.id, { kind: 'send', messageId: randomUUID(), text: 'change the title', context: [], ...CLOUD });
    if (turn.kind !== 'started') throw new Error('the turn should start');
    await core.discardChatProposal(fx.ctx, conversation.id, first.messageId, first.proposalId, key());
    const finished = await core.finishChatTurn(fx.ctx, conversation.id, turn.assistantMessageId, {
      status: 'done',
      parts: [{ type: 'task_proposal', proposalId: randomUUID(), listId: null, tasks: [{ title: 'Other', description: null, dueDate: null, priority: null, files: [] }], replaces: first.proposalId }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });
    expect(finished.message.proposal).toMatchObject({ replaces: null, outcome: null });
    expect(await outcomeRows()).toEqual([expect.objectContaining({ proposalId: first.proposalId, state: 'discarded' })]);

    const selfTurn = await core.startChatTurn(fx.ctx, conversation.id, { kind: 'send', messageId: randomUUID(), text: 'again', context: [], ...CLOUD });
    if (selfTurn.kind !== 'started') throw new Error('the turn should start');
    const selfId = randomUUID();
    const self = await core.finishChatTurn(fx.ctx, conversation.id, selfTurn.assistantMessageId, {
      status: 'done',
      parts: [{ type: 'task_proposal', proposalId: selfId, listId: null, tasks: [{ title: 'The same, itself', description: null, dueDate: null, priority: null, files: [] }], replaces: selfId }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });
    expect(self.message.proposal).toMatchObject({ proposalId: selfId, replaces: null, outcome: null });
    expect(await outcomeRows()).toHaveLength(1);

    const { response: other } = await core.createConversation(fx.ctx, {}, key());
    const elsewhere = await proposeInTurn(other.id, 'create', [{ title: 'Over there', description: null, dueDate: null, priority: null, files: [] }], first.proposalId);
    expect(elsewhere.finished.message.proposal?.replaces).toBeNull();
    expect(await core.chatProposalStatus(fx.ctx, other.id, first.proposalId)).toBeNull();
    expect(await core.chatProposalStatus(fx.ctx, conversation.id, 'proposal')).toBeNull();
    const stranger = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    expect(await domainErrorOf(core.chatProposalStatus({ workspaceId: fx.workspaceId, actorId: stranger.actor.id }, conversation.id, first.proposalId))).toEqual({ kind: 'not_found', resource: 'conversation' });
  });
});
