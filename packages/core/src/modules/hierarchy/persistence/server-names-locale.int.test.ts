import { ExecutionContext, STATUS_TEMPLATES, STATUS_TEMPLATES_BY_LOCALE, type Locale, type ViewOptions } from '@physalis/contracts';
import { actors, items, tasks, users, views } from '@physalis/db';
import {
  createChatConversation,
  createCoreFixture,
  createList,
  grantAgentSession,
  insertChatMessage,
  listStatuses,
  openTestDb,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { inTransaction, writerLocale } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the languages');
});

const key = () => randomUUID();

const DEFAULTS: Record<Locale, string[]> = {
  en: ['To do', 'In progress', 'Done'],
  'pt-BR': ['Para fazer', 'Em andamento', 'Concluída'],
};
const LOCALES: readonly Locale[] = ['en', 'pt-BR'];

async function speaks(locale: Locale): Promise<void> {
  const mine = testDb.db.select({ id: actors.userId }).from(actors).where(eq(actors.id, fx.actorId));
  await testDb.db.update(users).set({ locale }).where(inArray(users.id, mine));
}

const namesOf = async (listId: string) => (await listStatuses(testDb.db, fx.workspaceId, listId)).map((status) => status.name);

describe('[core:default-statuses-locale] the default statuses of a new list', () => {
  it.each(LOCALES)('[core:default-statuses-locale] a list created by a person who speaks %s', async (locale) => {
    await speaks(locale);
    const { response } = await core.createList(fx.ctx, { spaceId: fx.spaceId, name: 'From the person' }, key());
    expect(await namesOf(response.id)).toEqual(DEFAULTS[locale]);
  });

  it.each(LOCALES)('[core:default-statuses-locale] a list created by an agent follows who created the connection (%s)', async (locale) => {
    await speaks(locale);
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const { response } = await core.createList(agent.ctx, { spaceId: fx.spaceId, name: 'Of the agent' }, key());
    expect(await namesOf(response.id)).toEqual(DEFAULTS[locale]);
  });

  it.each(LOCALES)('[core:default-statuses-locale] a list created by the Brain follows the person of the conversation (%s)', async (locale) => {
    await speaks(locale);
    const { item } = await createChatConversation(testDb.db, { workspaceId: fx.workspaceId, authorActorId: fx.actorId, title: 'Structure' });
    await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, authorActorId: fx.actorId, parts: [{ type: 'text', text: 'create' }] });
    const answer = await insertChatMessage(testDb.db, { workspaceId: fx.workspaceId, conversationItemId: item.id, role: 'assistant', status: 'streaming', parts: [] });

    const result = await core.applyChatStructureAction(
      fx.ctx,
      { conversationId: item.id, messageId: answer.id, seq: 1 },
      { action: 'create_list', spaceId: fx.spaceId, name: 'From the Brain' },
      { hideLocalOnly: true },
    );

    if (result.kind !== 'applied') throw new Error('the action changed nothing');
    expect(await namesOf(result.action.nodeId)).toEqual(DEFAULTS[locale]);
  });

  it('[core:default-statuses-locale] with no person behind the write the language is the default one', async () => {
    await speaks('pt-BR');
    const locale = await inTransaction(testDb.db, (tx) => writerLocale(tx, { workspaceId: ExecutionContext.shape.workspaceId.parse(fx.workspaceId), actorId: ExecutionContext.shape.actorId.parse(fx.agentActorId) }));
    expect(locale).toBe('en');
  });
});

describe('[core:status-template-locale] applying a status template', () => {
  const cases = LOCALES.flatMap((locale) => STATUS_TEMPLATES.map((template) => [template.id, locale] as const));

  it.each(cases)('[core:status-template-locale] the %s template writes the names in %s', async (templateId, locale) => {
    await speaks(locale);
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'From the model' });
    const expected = STATUS_TEMPLATES_BY_LOCALE[locale].find((template) => template.id === templateId)?.statuses ?? [];

    await core.replaceStatuses(fx.ctx, list.id, { source: { kind: 'template', templateId } }, key());

    const written = await listStatuses(testDb.db, fx.workspaceId, list.id);
    const byName = new Map(written.map((status) => [status.name, { color: status.color, group: status.group }]));
    expect(written).toHaveLength(expected.length);
    for (const entry of expected) expect(byName.get(entry.name)).toEqual({ color: entry.color, group: entry.group });
  });
});

describe('[core:status-template-locale] reapplying a template after changing language', () => {
  it('[core:status-template-locale] the statuses keep their ids and tasks, renamed to the new language, and back', async () => {
    await speaks('pt-BR');
    const { list } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Videos' });
    const apply = async () => (await core.replaceStatuses(fx.ctx, list.id, { source: { kind: 'template', templateId: 'video' } }, key())).response;
    const portuguese = (await apply()).items;
    const taken = portuguese.filter((status) => status.group === 'active').slice(0, 3);
    expect(taken.map((status) => status.name)).toEqual(['Roteiro', 'Gravação', 'Edição']);
    for (const status of taken) await core.createTask(fx.ctx, { listId: list.id, title: status.name, statusId: status.id }, key());
    const state = async () =>
      testDb.db
        .select({ title: items.title, statusId: tasks.statusId, revision: items.revision })
        .from(tasks)
        .innerJoin(items, eq(items.id, tasks.itemId))
        .where(eq(tasks.listId, list.id))
        .orderBy(asc(items.title));
    const before = await state();
    expect(before).toHaveLength(3);
    const ids = portuguese.map((status) => status.id);

    await speaks('en');
    const english = await apply();

    expect(english.movedCount).toBe(0);
    expect(english.items.map((status) => status.id)).toEqual(ids);
    expect(english.items.map((status) => status.name)).toEqual(['Idea', 'Script', 'Recording', 'Editing', 'Review', 'Scheduled', 'Published']);
    expect(await state()).toEqual(before);

    await speaks('pt-BR');
    const back = await apply();

    expect(back.movedCount).toBe(0);
    expect(back.items.map((status) => [status.id, status.name])).toEqual(portuguese.map((status) => [status.id, status.name]));
    expect(await state()).toEqual(before);
  });
});

describe('[core:origin-view-locale] the origin views', () => {
  const options: ViewOptions = {
    version: 1,
    sort: 'manual',
    groupBy: 'status',
    columns: [],
    priorities: [],
    types: [],
    showClosed: true,
    tagIds: [],
    cardFieldIds: [],
    query: '',
    filter: null,
  };

  it.each([
    ['en', ['List', 'Board']],
    ['pt-BR', ['Lista', 'Quadro']],
  ] as const)('[core:origin-view-locale] the first save names them in %s', async (locale, names) => {
    await speaks(locale);
    for (const kind of ['list', 'board'] as const) {
      await core.saveOriginView(fx.ctx, fx.listId, { kind, expectedRevision: null, options }, key());
    }
    const stored = await testDb.db
      .select({ name: views.name })
      .from(views)
      .where(and(eq(views.workspaceId, fx.workspaceId), eq(views.listId, fx.listId)))
      .orderBy(asc(views.kind));
    expect(stored.map((view) => view.name).sort()).toEqual([...names].sort());
  });

  it('[core:origin-view-locale] a stored name is not rewritten when the person changes language', async () => {
    await speaks('pt-BR');
    const first = await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options }, key());
    await speaks('en');
    const again = await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: first.response.revision, options: { ...options, sort: 'due' } }, key());
    expect(again.response.name).toBe('Lista');
  });
});
