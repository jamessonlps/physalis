import { CHAT_MESSAGES_PAGE, type AiProviderId, type ChatPart, type Locale } from '@physalis/contracts';
import { actors, aiUsage, items, users } from '@physalis/db';
import { createChatConversation, createCoreFixture, createTaskViaCore, createUserActor, domainErrorOf, insertChatMessage, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { StartedChatTurn } from '../domain/chat.ts';
import type { ChatUsageCatalog } from '../domain/chat-usage.ts';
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
  fx = await createCoreFixture(testDb.db, 'Workspace of the chat export and usage');
});

const key = () => randomUUID();
const NOW = new Date('2026-11-21T23:30:00.000Z');
const label = (provider: string, model: string) => `${provider}/${model}`;
const catalog: ChatUsageCatalog = { providerKind: (provider) => (provider === 'ollama' ? 'local' : 'cloud'), modelName: (_provider, model) => `name of ${model}` };

async function conversationOf(title: string, ctx = fx.ctx): Promise<string> {
  return (await core.createConversation(ctx, { title }, key())).response.id;
}

async function setTimeZone(timeZone: string): Promise<void> {
  const [actor] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
  await testDb.db.update(users).set({ timezone: timeZone }).where(eq(users.id, String(actor?.userId)));
}

async function setLocale(locale: Locale): Promise<void> {
  const [actor] = await testDb.db.select({ userId: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
  await testDb.db.update(users).set({ locale }).where(eq(users.id, String(actor?.userId)));
}

describe('export the conversation', () => {
  it('[core:chat-export-whole-conversation] a conversation with more responses than one page comes out whole, in order, and the paged read does not', async () => {
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Long Chat' });
    const turns = 60;
    for (let turn = 0; turn < turns; turn += 1) {
      const at = new Date(Date.UTC(2026, 10, 21, 12, 0, turn));
      await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, seq: 2 * turn + 1, parts: [{ type: 'text', text: `question ${String(turn)}` }], createdAt: at });
      await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', seq: 2 * turn + 2, parts: [{ type: 'text', text: `answer ${String(turn)}` }], createdAt: at });
    }

    const page = await core.getConversation(fx.ctx, item.id, {});
    expect(page.messages).toHaveLength(CHAT_MESSAGES_PAGE);
    expect(page.earlierCursor).not.toBeNull();

    const exported = await core.exportChatConversation(fx.ctx, item.id, { format: 'md' }, { modelLabel: label });
    const order = [...exported.markdown.matchAll(/^(question|answer) (\d+)$/gm)].map((match) => `${String(match[1])} ${String(match[2])}`);
    expect(order).toEqual(Array.from({ length: turns }, (_, turn) => [`question ${String(turn)}`, `answer ${String(turn)}`]).flat());
    expect(exported.markdown.startsWith('# Long Chat\n\nStarted on Nov 21, 2026 · 60 questions\n')).toBe(true);
    expect(exported.markdown).toContain('### Response — fake/test-model');
    expect(exported.fileName).toBe('long-chat-2026-11-21.md');
    expect(exported.displayName).toBe('Long Chat-2026-11-21.md');
  });

  it('[core:chat-export-whole-conversation] the time, the day and the file name follow the time zone of the profile of the person', async () => {
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Time zone' });
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, seq: 1, createdAt: new Date('2026-11-21T23:30:00.000Z') });

    const saoPaulo = await core.exportChatConversation(fx.ctx, item.id, { format: 'md' });
    expect(saoPaulo.markdown).toContain('Started on Nov 21, 2026 · 1 question');
    expect(saoPaulo.markdown).toContain('## Question (Nov 21, 2026 8:30 PM)');
    expect(saoPaulo.fileName).toBe('time-zone-2026-11-21.md');

    await setTimeZone('Asia/Tokyo');
    const tokyo = await core.exportChatConversation(fx.ctx, item.id, { format: 'md' });
    expect(tokyo.markdown).toContain('Started on Nov 22, 2026 · 1 question');
    expect(tokyo.markdown).toContain('## Question (Nov 22, 2026 8:30 AM)');
    expect(tokyo.fileName).toBe('time-zone-2026-11-22.md');
  });

  it('[core:chat-export-whole-conversation] the outcome of the proposal comes from the created tasks: pending, accepted and discarded', async () => {
    const id = await conversationOf('Proposal');
    const proposed = async (text: string) => {
      const proposalId = randomUUID();
      const started = await core.startChatTurn(fx.ctx, id, { kind: 'send', messageId: randomUUID(), text, context: [], providerKind: 'cloud', provider: 'openai', model: 'cloud-model' });
      if (started.kind !== 'started') throw new Error('the turn should start');
      const parts: ChatPart[] = [
        { type: 'text', text: `I propose ${text}.` },
        { type: 'task_proposal', proposalId, listId: fx.listId, tasks: [{ title: `Review ${text}`, description: null, dueDate: null, priority: null, files: [] }], replaces: null },
      ];
      await core.finishChatTurn(fx.ctx, id, started.assistantMessageId, { status: 'done', parts, usageId: null, traceId: null, errorCode: null });
      return { proposalId, messageId: started.assistantMessageId };
    };
    const first = await proposed('a');
    const second = await proposed('b');
    await proposed('c');

    const pending = await core.exportChatConversation(fx.ctx, id, { format: 'md' });
    expect(pending.markdown.match(/\*\*Task proposal:\*\* Pending/g)).toHaveLength(3);
    expect(pending.markdown).toContain('### Response — openai cloud-model');

    const accepted = await core.acceptChatProposal(fx.ctx, id, first.messageId, first.proposalId, { listId: fx.listId, taskIndexes: [0] }, key());
    const ref = String(accepted.response.outcome.tasks[0]?.ref);
    await core.discardChatProposal(fx.ctx, id, second.messageId, second.proposalId, key());

    const { markdown } = await core.exportChatConversation(fx.ctx, id, { format: 'md' });
    expect(markdown).toContain(`**Task proposal:** Created: ${ref}\n- ${ref} — Review a`);
    expect(markdown).toContain('**Task proposal:** Discarded\n- Review b');
    expect(markdown).toContain('**Task proposal:** Pending\n- Review c');
  });

  it('[core:chat-export-whole-conversation] another person and another workspace get 404, the agent 403, a format other than md 422, and nothing is written', async () => {
    const id = await conversationOf('Mine');
    const before = await testDb.db.$count(items, eq(items.workspaceId, fx.workspaceId));
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const far = await createCoreFixture(testDb.db, 'Another workspace');
    const notFound = { kind: 'not_found', resource: 'conversation' };
    expect(await domainErrorOf(core.exportChatConversation({ workspaceId: fx.workspaceId, actorId: actor.id }, id, { format: 'md' }))).toMatchObject(notFound);
    expect(await domainErrorOf(core.exportChatConversation(far.ctx, id, { format: 'md' }))).toMatchObject(notFound);
    expect(await domainErrorOf(core.exportChatConversation(fx.ctx, randomUUID(), { format: 'md' }))).toMatchObject(notFound);
    expect(await domainErrorOf(core.exportChatConversation({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, id, { format: 'md' }))).toMatchObject({ kind: 'forbidden' });
    expect(await domainErrorOf(core.exportChatConversation(fx.ctx, id, { format: 'pdf' }))).toMatchObject({ kind: 'validation' });
    expect(await testDb.db.$count(items, eq(items.workspaceId, fx.workspaceId))).toBe(before);
  });

  it('[core:chat-export-profile-locale] export and saved edit card follow the profile locale, while already stored cards stay as recorded', async () => {
    const task = await createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Ship i18n' });
    const id = await conversationOf('???');
    await setTimeZone('America/Sao_Paulo');
    await setLocale('en');

    const started = await core.startChatTurn(fx.ctx, id, {
      kind: 'send',
      messageId: randomUUID(),
      text: 'Update task',
      context: [],
      providerKind: 'cloud',
      provider: 'openai',
      model: 'cloud-model',
    });
    if (started.kind !== 'started') throw new Error('the turn should start');

    const enEdit = await core.applyChatTaskEdit(
      fx.ctx,
      { conversationId: id, messageId: started.assistantMessageId, seq: 1 },
      { ref: task.ref, expectedRevision: 1, changes: { priority: 'urgent', estimateMinutes: 90, dueDate: '2026-10-27', assignee: 'me' } },
      { hideLocalOnly: true },
    );
    if (enEdit.kind !== 'applied') throw new Error('expected applied edit');
    expect(enEdit.edit.changes).toEqual([
      { field: 'priority', label: 'Priority', before: '—', after: 'Urgent' },
      { field: 'dueDate', label: 'Due date', before: '—', after: 'Oct 27, 2026' },
      { field: 'assignee', label: 'Assignee', before: '—', after: 'You' },
      { field: 'estimateMinutes', label: 'Estimate', before: '—', after: '1 h 30 min' },
    ]);
    await core.finishChatTurn(fx.ctx, id, started.assistantMessageId, {
      status: 'done',
      parts: [{ type: 'text', text: 'Updated.' }, { type: 'task_edit', ...enEdit.edit }],
      usageId: null,
      traceId: null,
      errorCode: null,
    });

    const exportedEn = await core.exportChatConversation(fx.ctx, id, { format: 'md' });
    expect(exportedEn.fileName).toMatch(/^conversation-\d{4}-\d{2}-\d{2}\.md$/);
    expect(exportedEn.markdown).toContain('## Question (');
    expect(exportedEn.markdown).toContain('### Response — openai cloud-model');
    expect(exportedEn.markdown).toContain(`**Brain edit:** ${task.ref} — Ship i18n`);
    expect(exportedEn.markdown).toContain('- Priority: — → Urgent');
    expect(exportedEn.markdown).toContain('- Due date: — → Oct 27, 2026');
    expect(exportedEn.markdown).toContain('- Assignee: — → You');
    expect(exportedEn.markdown).toContain('- Estimate: — → 1 h 30 min');

    await setLocale('pt-BR');
    const exportedPt = await core.exportChatConversation(fx.ctx, id, { format: 'md' });
    expect(exportedPt.fileName).toMatch(/^conversa-\d{4}-\d{2}-\d{2}\.md$/);
    expect(exportedPt.markdown).toContain('## Pergunta (');
    expect(exportedPt.markdown).toContain('### Resposta — openai cloud-model');
    expect(exportedPt.markdown).toContain(`**Edição do Brain:** ${task.ref} — Ship i18n`);
    expect(exportedPt.markdown).toContain('- Priority: — → Urgent');

    const second = await core.startChatTurn(fx.ctx, id, {
      kind: 'send',
      messageId: randomUUID(),
      text: 'Update again',
      context: [],
      providerKind: 'cloud',
      provider: 'openai',
      model: 'cloud-model',
    });
    if (second.kind !== 'started') throw new Error('the second turn should start');
    const ptEdit = await core.applyChatTaskEdit(
      fx.ctx,
      { conversationId: id, messageId: second.assistantMessageId, seq: 1 },
      { ref: task.ref, expectedRevision: 2, changes: { priority: 'high', estimateMinutes: 135, dueDate: '2026-10-28' } },
      { hideLocalOnly: true },
    );
    if (ptEdit.kind !== 'applied') throw new Error('expected applied pt edit');
    expect(ptEdit.edit.changes).toEqual([
      { field: 'priority', label: 'Prioridade', before: 'Urgente', after: 'Alta' },
      { field: 'dueDate', label: 'Prazo', before: '27/10/2026', after: '28/10/2026' },
      { field: 'estimateMinutes', label: 'Estimativa', before: '1 h 30', after: '2 h 15' },
    ]);
  });

  it('[core:chat-export-whole-conversation] a conversation with no message comes out with only the title, and a deleted one is 404', async () => {
    const id = await conversationOf('Empty');
    const exported = await core.exportChatConversation(fx.ctx, id, { format: 'md' });
    expect(exported.markdown).toBe('# Empty\n\nno questions\n');
    expect(exported.fileName).toMatch(/^empty-\d{4}-\d{2}-\d{2}\.md$/);
    await core.deleteConversation(fx.ctx, id, key());
    expect(await domainErrorOf(core.exportChatConversation(fx.ctx, id, { format: 'md' }))).toMatchObject({ kind: 'not_found' });
  });
});

describe('conversation usage', () => {
  async function reserve(provider: AiProviderId, model: string, kind: 'cloud' | 'local') {
    return core.reserveAiCall(
      fx.ctx,
      { callId: randomUUID(), provider, providerKind: kind, model, feature: 'chat', estimateMicros: 100, scopeSpaceIds: [], limitMicros: 1_000_000, maxInFlight: 20, expiresInSeconds: 120 },
      NOW,
    );
  }

  async function turn(conversationId: string, provider: AiProviderId, model: string, providerKind: 'cloud' | 'local'): Promise<StartedChatTurn> {
    const started = await core.startChatTurn(fx.ctx, conversationId, { kind: 'send', messageId: randomUUID(), text: 'Question', context: [], providerKind, provider, model });
    if (started.kind !== 'started') throw new Error('the turn should start');
    return started;
  }

  async function answered(conversationId: string, provider: AiProviderId, model: string, kind: 'cloud' | 'local', usageId: string | null): Promise<void> {
    const started = await turn(conversationId, provider, model, kind);
    await core.finishChatTurn(fx.ctx, conversationId, started.assistantMessageId, { status: 'done', parts: [{ type: 'text', text: 'Ok.' }], usageId, traceId: null, errorCode: null });
  }

  it('[core:chat-usage-by-provider] sums per provider and model, from the most expensive to the cheapest; local costs zero; the released reservation and the one without settlement stay out; the total checks out', async () => {
    const id = await conversationOf('With usage');
    const first = await reserve('anthropic', 'claude-sonnet-5-5', 'cloud');
    await core.settleAiCall(fx.ctx, first.usageId, { costMicros: 400, inputTokens: 1000, outputTokens: 200 }, NOW);
    const second = await reserve('anthropic', 'claude-sonnet-5-5', 'cloud');
    await core.settleAiCall(fx.ctx, second.usageId, { costMicros: 100, inputTokens: 500, outputTokens: 50 }, NOW);
    const other = await reserve('openai', 'gpt-6.2-sol', 'cloud');
    await core.settleAiCall(fx.ctx, other.usageId, { costMicros: 900, inputTokens: 300, outputTokens: 30 }, NOW);
    const local = await reserve('ollama', 'gemma4', 'local');
    await core.settleAiCall(fx.ctx, local.usageId, { costMicros: 0, inputTokens: 70, outputTokens: 7 }, NOW);
    const released = await reserve('google', 'gemini-4-hydrogen', 'cloud');
    await core.releaseAiCall(fx.ctx, released.usageId, { errorCode: 'provider_error' }, NOW);
    const pending = await reserve('google', 'gemini-4-neon', 'cloud');
    for (const [provider, model, kind, usage] of [
      ['anthropic', 'claude-sonnet-5-5', 'cloud', first.usageId],
      ['anthropic', 'claude-sonnet-5-5', 'cloud', second.usageId],
      ['openai', 'gpt-6.2-sol', 'cloud', other.usageId],
      ['ollama', 'gemma4', 'local', local.usageId],
      ['google', 'gemini-4-hydrogen', 'cloud', released.usageId],
      ['google', 'gemini-4-neon', 'cloud', pending.usageId],
      ['google', 'gemini-4-neon', 'cloud', null],
    ] as const) {
      await answered(id, provider, model, kind, usage);
    }

    const usage = await core.getChatUsage(fx.ctx, id, catalog);
    expect(usage.byModel).toEqual([
      { provider: 'openai', providerKind: 'cloud', model: 'gpt-6.2-sol', modelName: 'name of gpt-6.2-sol', calls: 1, inputTokens: 300, outputTokens: 30, costMicros: 900 },
      { provider: 'anthropic', providerKind: 'cloud', model: 'claude-sonnet-5-5', modelName: 'name of claude-sonnet-5-5', calls: 2, inputTokens: 1500, outputTokens: 250, costMicros: 500 },
      { provider: 'ollama', providerKind: 'local', model: 'gemma4', modelName: 'name of gemma4', calls: 1, inputTokens: 70, outputTokens: 7, costMicros: 0 },
    ]);
    expect(usage.total).toEqual({ calls: 4, inputTokens: 1870, outputTokens: 287, costMicros: 1400 });

    const elsewhere = await conversationOf('No usage');
    expect(await core.getChatUsage(fx.ctx, elsewhere, catalog)).toEqual({ byModel: [], total: { calls: 0, inputTokens: 0, outputTokens: 0, costMicros: 0 } });
    expect(await testDb.db.$count(aiUsage, eq(aiUsage.workspaceId, fx.workspaceId))).toBe(6);
  });

  it('[core:chat-usage-by-provider] another person, another workspace and a deleted conversation are 404; the agent is 403', async () => {
    const id = await conversationOf('Mine');
    const { actor } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId });
    const far = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.getChatUsage({ workspaceId: fx.workspaceId, actorId: actor.id }, id, catalog))).toMatchObject({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.getChatUsage(far.ctx, id, catalog))).toMatchObject({ kind: 'not_found', resource: 'conversation' });
    expect(await domainErrorOf(core.getChatUsage({ workspaceId: fx.workspaceId, actorId: fx.agentActorId }, id, catalog))).toMatchObject({ kind: 'forbidden' });
    await core.deleteConversation(fx.ctx, id, key());
    expect(await domainErrorOf(core.getChatUsage(fx.ctx, id, catalog))).toMatchObject({ kind: 'not_found' });
  });
});
