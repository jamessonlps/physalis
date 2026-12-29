import { DESCRIPTION_MAX_LENGTH, type Locale, type SnippetPart } from '@physalis/contracts';
import { items, tasks, users } from '@physalis/db';
import { createCoreFixture, createTaskViaCore, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { SNIPPET_MAX_WORDS, SNIPPET_MIN_WORDS } from '../domain/search-snippet.ts';
import { createCore } from '../../../create-core.ts';
import { createTask } from '../../tasks/index.ts';
import { searchTasks } from './search-tasks.ts';

let testDb: TestDb;
let a: CoreFixture;
let b: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  a = await createCoreFixture(testDb.db, 'Workspace A');
  b = await createCoreFixture(testDb.db, 'Workspace B');
});

let keyCounter = 0;

async function create(fx: CoreFixture, title: string, descriptionMd = '') {
  keyCounter += 1;
  return createTask(testDb.db, fx.ctx, { listId: fx.listId, title, descriptionMd }, `search-${String(keyCounter)}`);
}

async function refsFor(fx: CoreFixture, q: string, limit?: number): Promise<string[]> {
  const result = await searchTasks(testDb.db, fx.ctx, limit === undefined ? { q } : { q, limit });
  return result.items.map((item) => item.ref);
}

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should have refused with a domain error');
}

describe('[core:search-lexical] lexical search of tasks', () => {
  it('[core:search-lexical] ignores accents at both ends', async () => {
    const accented = await create(a, 'Revisar a ação de lançamento');
    const plain = await create(a, 'Revisar a acao do fornecedor');

    expect(await refsFor(a, 'acao')).toEqual(expect.arrayContaining([accented.ref, plain.ref]));
    expect(await refsFor(a, 'AÇÃO')).toHaveLength(2);
    expect(await refsFor(a, 'lancamento')).toEqual([accented.ref]);
  });

  it('[core:search-lexical] uses the Portuguese stem: a plural finds the singular and the other way around', async () => {
    const report = await create(a, 'Preparar o relatório mensal');
    const launches = await create(a, 'Acompanhar os lançamentos');

    expect(await refsFor(a, 'relatórios')).toEqual([report.ref]);
    expect(await refsFor(a, 'lançamento')).toEqual([launches.ref]);
    expect(await refsFor(a, 'viagem')).toEqual([]);
  });

  it('[core:search-lexical] title weighs more than description, even with the other task created earlier', async () => {
    const inDescription = await create(a, 'Weekly meeting', 'Bring the printed budget');
    const inTitle = await create(a, 'Quarter budget', 'Shared spreadsheet');

    const result = await searchTasks(testDb.db, a.ctx, { q: 'budget' });

    expect(result.items.map((item) => item.ref)).toEqual([inTitle.ref, inDescription.ref]);
    const [first, second] = result.items;
    expect(first?.score).toBeGreaterThan(second?.score ?? Number.POSITIVE_INFINITY);
    expect(first).toMatchObject({ id: inTitle.id, title: 'Quarter budget', listId: a.listId, parentTaskId: null });
  });

  it('[core:search-lexical] the exact ref comes first, even without matching the text and with another task of higher rank', async () => {
    const mentions = await create(a, 'Review TASK-3 and TASK-3', 'Depends on TASK-3');
    await create(a, 'Something else');
    const target = await create(a, 'No relation at all');

    expect(target.ref).toBe('TASK-3');
    expect(await refsFor(a, 'TASK-3')).toEqual([target.ref, mentions.ref]);
    expect((await refsFor(a, 'task-3'))[0]).toBe(target.ref);
  });

  it('[core:search-lexical] a tie in rank is broken by the id, and the limit cuts the list', async () => {
    const created = [];
    for (let index = 0; index < 5; index += 1) created.push(await create(a, 'Conferir estoque'));

    const all = await searchTasks(testDb.db, a.ctx, { q: 'estoque' });
    const sortedIds = created.map((task) => task.id).sort();

    expect(all.items.map((item) => item.id)).toEqual(sortedIds);
    expect(new Set(all.items.map((item) => item.score)).size).toBe(1);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'estoque', limit: 2 })).items.map((item) => item.id)).toEqual(sortedIds.slice(0, 2));
  });

  it('[core:search-lexical] understands web search syntax: phrase, OR and exclusion', async () => {
    const phrase = await create(a, 'Marketing digital Plan');
    const other = await create(a, 'Marketing content');

    expect(await refsFor(a, '"marketing digital"')).toEqual([phrase.ref]);
    expect(await refsFor(a, 'marketing -digital')).toEqual([other.ref]);
    expect((await refsFor(a, 'digital or content')).sort()).toEqual([phrase.ref, other.ref].sort());
  });

  it('[core:search-lexical] a query made only of stopwords finds nothing, and an empty query is a validation error', async () => {
    await create(a, 'De a para o');

    expect(await refsFor(a, 'de a')).toEqual([]);
    expect(await domainErrorOf(searchTasks(testDb.db, a.ctx, { q: '  ' }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['q'], code: 'too_small' }],
    });
  });

  it('[core:search-lexical] never crosses workspaces, not even by ref', async () => {
    const inA = await create(a, 'Inventário do depósito');
    const inB = await create(b, 'Inventário do depósito');
    const onlyInB = await create(b, 'Cash closing');

    expect(await refsFor(a, 'inventario')).toEqual([inA.ref]);
    expect((await searchTasks(testDb.db, a.ctx, { q: 'inventario' })).items.map((item) => item.id)).toEqual([inA.id]);
    expect(await refsFor(a, onlyInB.ref)).toEqual([]);
    expect(await refsFor(a, 'closing')).toEqual([]);
    expect(await refsFor(b, 'inventario')).toEqual([inB.ref]);
  });

  it('[core:search-lexical] an actor without access to the workspace gets forbidden', async () => {
    expect(await domainErrorOf(searchTasks(testDb.db, { workspaceId: a.workspaceId, actorId: b.actorId }, { q: 'x' }))).toEqual({
      kind: 'forbidden',
    });
  });
});

describe('[core:search-two-languages] words in Portuguese and in English', () => {
  async function speak(locale: Locale) {
    await testDb.db.update(users).set({ locale }).where(eq(users.id, sql`(select user_id from actors where id = ${a.ctx.actorId})`));
  }

  const marked = (snippet: SnippetPart[] | null | undefined) => snippet?.filter((part) => part.match).map((part) => part.text);

  it.each(['en', 'pt-BR'] as const)('[core:search-two-languages] with the profile in %s, singular and plural find each other in both languages, with the snippet marked', async (locale) => {
    await speak(locale);
    const meeting = await create(a, 'Weekly meeting', 'Prepare the companies report before the meeting.');
    const planning = await create(a, 'Reunião semanal', 'Levar os relatórios da equipe para a reunião.');

    const plural = await searchTasks(testDb.db, a.ctx, { q: 'meetings' });
    expect(plural.items.map((item) => item.ref)).toEqual([meeting.ref]);
    expect(marked(plural.items[0]?.snippet)).toEqual(['meeting']);
    const singular = await searchTasks(testDb.db, a.ctx, { q: 'company' });
    expect(marked(singular.items[0]?.snippet)).toEqual(['companies']);
    const portuguese = await searchTasks(testDb.db, a.ctx, { q: 'relatório' });
    expect(portuguese.items.map((item) => item.ref)).toEqual([planning.ref]);
    expect(marked(portuguese.items[0]?.snippet)).toEqual(['relatórios']);
  });

  it('[core:search-two-languages] an excluded word leaves in both languages, in the singular and in the plural', async () => {
    const kept = await create(a, 'Budget approved');
    await create(a, 'Budget with companies');
    await create(a, 'Budget com reuniões');

    expect(await refsFor(a, 'budget -company -reunião')).toEqual([kept.ref]);
    expect(await refsFor(a, 'budget -"with companies" -reunião')).toEqual([kept.ref]);
  });

  it('[core:search-two-languages] the stop words of both languages find nothing on their own and do not get in the way of the others', async () => {
    const meeting = await create(a, 'The minutes of the meeting');
    const planning = await create(a, 'A pauta da reunião');

    expect(await refsFor(a, 'of the')).toEqual([]);
    expect(await refsFor(a, 'de a')).toEqual([]);
    expect(await refsFor(a, 'minutes from the meetings')).toEqual([meeting.ref]);
    expect(await refsFor(a, 'pauta de reunião')).toEqual([planning.ref]);
  });
});

describe('[core:archived-outside-search] archived and deleted', () => {
  it('[core:archived-outside-search] archived and deleted items stay out of the search, by text and by exact ref', async () => {
    const visible = await create(a, 'Winter campaign');
    const archived = await create(a, 'Old winter campaign');
    const deleted = await create(a, 'Canceled winter campaign');
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));

    expect(await refsFor(a, 'winter campaign')).toEqual([visible.ref]);
    expect(await refsFor(a, archived.ref)).toEqual([]);
    expect(await refsFor(a, deleted.ref)).toEqual([]);
  });
});

async function snippetOf(fx: CoreFixture, q: string, ref: string): Promise<SnippetPart[] | null | undefined> {
  const result = await searchTasks(testDb.db, fx.ctx, { q });
  return result.items.find((item) => item.ref === ref)?.snippet;
}

const textOf = (parts: SnippetPart[] | null | undefined): string => (parts ?? []).map((part) => part.text).join('');
const matchesOf = (parts: SnippetPart[] | null | undefined): string[] => (parts ?? []).filter((part) => part.match).map((part) => part.text);

describe('[core:search-with-excerpt] description snippet in the search', () => {
  it('[core:search-with-excerpt] marks the term in the description with the accent and capitals of the original text', async () => {
    const task = await create(a, 'Plano do trimestre', 'Antes de tudo, a AÇÃO de lançamento depende do orçamento.');

    expect(await snippetOf(a, 'acao', task.ref)).toEqual([
      { text: 'Antes de tudo, a ', match: false },
      { text: 'AÇÃO', match: true },
      { text: ' de lançamento depende do orçamento.', match: false },
    ]);
  });

  it('[core:search-with-excerpt] matches by stem: "relatórios" marks "relatório" and "lançamento" marks "Lançamentos"', async () => {
    const report = await create(a, 'Reunião', 'Preparar o relatório mensal antes da sexta.');
    const launches = await create(a, 'Marketing', 'Acompanhar os Lançamentos da semana.');

    expect(matchesOf(await snippetOf(a, 'relatórios', report.ref))).toEqual(['relatório']);
    expect(matchesOf(await snippetOf(a, 'lançamento', launches.ref))).toEqual(['Lançamentos']);
  });

  it('[core:search-with-excerpt] marks each occurrence and understands web search syntax (phrase and OR)', async () => {
    const task = await create(a, 'Study', 'Café com leite, depois leite sem café e chá.');
    const phrase = await create(a, 'Receita', 'Misture farinha de trigo com água morna.');

    expect(matchesOf(await snippetOf(a, 'café', task.ref))).toEqual(['Café', 'café']);
    expect(matchesOf(await snippetOf(a, 'chá OR leite', task.ref))).toEqual(['leite', 'leite', 'chá']);
    expect(matchesOf(await snippetOf(a, '"farinha de trigo"', phrase.ref))).toEqual(['farinha', 'trigo']);
  });

  it('[core:search-with-excerpt] null when the term is only in the title', async () => {
    const task = await create(a, 'Quarter budget', 'Spreadsheet shared with the team.');

    const result = await searchTasks(testDb.db, a.ctx, { q: 'budget' });

    expect(result.items.map((item) => item.ref)).toEqual([task.ref]);
    expect(result.items[0]?.snippet).toBeNull();
  });

  it('[core:search-with-excerpt] null when the term only matches the ref, and null with an empty description', async () => {
    await create(a, 'First');
    const target = await create(a, 'No text, none', '');
    const other = await create(a, 'Another task', 'No relation to the number.');

    expect(await snippetOf(a, target.ref, target.ref)).toBeNull();
    expect(await snippetOf(a, 'text', target.ref)).toBeNull();
    const byRef = await searchTasks(testDb.db, a.ctx, { q: target.ref });
    expect(byRef.items.map((item) => [item.ref, item.snippet])).toEqual([[target.ref, null]]);
    expect(other.ref).not.toBe(target.ref);
  });

  it('[core:search-with-excerpt] a long description is cut around the term, with ellipses at both ends', async () => {
    const before = Array.from({ length: 60 }, (_, index) => `before${String(index)}`).join(' ');
    const after = Array.from({ length: 60 }, (_, index) => `after${String(index)}`).join(' ');
    const task = await create(a, 'Long document', `${before} important ${after}`);

    const parts = await snippetOf(a, 'important', task.ref);

    expect(parts?.[0]).toMatchObject({ match: false });
    expect(parts?.[0]?.text.startsWith('…')).toBe(true);
    expect(parts?.at(-1)?.text.endsWith('…')).toBe(true);
    expect(matchesOf(parts)).toEqual(['important']);
    const words = textOf(parts).replaceAll('…', ' ').trim().split(/\s+/);
    expect(words.length).toBeLessThanOrEqual(SNIPPET_MAX_WORDS);
    expect(words.length).toBeGreaterThanOrEqual(SNIPPET_MIN_WORDS);
    expect(textOf(parts)).toContain('before59 important after0');
    expect(textOf(parts)).not.toContain('before0 ');
    expect(textOf(parts)).not.toContain('after59');
  });

  it('[core:search-with-excerpt] no ellipses when the snippet is the whole description, and only on the cut side when one side is cut', async () => {
    const whole = await create(a, 'Short', 'Review the contract today.');
    const startsWithTerm = await create(a, 'Starts', `contract ${Array.from({ length: 50 }, (_, index) => `word${String(index)}`).join(' ')}`);
    const endsWithTerm = await create(a, 'Ends', `${Array.from({ length: 50 }, (_, index) => `word${String(index)}`).join(' ')} contract`);

    expect(textOf(await snippetOf(a, 'contract', whole.ref))).toBe('Review the contract today.');
    const first = await snippetOf(a, 'contract', startsWithTerm.ref);
    expect(textOf(first).startsWith('contract ')).toBe(true);
    expect(textOf(first).endsWith('…')).toBe(true);
    const last = await snippetOf(a, 'contract', endsWithTerm.ref);
    expect(textOf(last).startsWith('…')).toBe(true);
    expect(textOf(last).endsWith(' contract')).toBe(true);
  });

  it('[core:search-with-excerpt] keeps the line breaks and spaces of the original text', async () => {
    const task = await create(a, 'Notes', 'First line\n\nitem with budget\n  continuation\tend');

    expect(await snippetOf(a, 'budget', task.ref)).toEqual([
      { text: 'First line\n\nitem with ', match: false },
      { text: 'budget', match: true },
      { text: '\n  continuation\tend', match: false },
    ]);
  });

  it('[core:search-with-excerpt] text that looks like a marker in the description does not become a marked snippet and does not break the search', async () => {
    const lookalike = await create(a, 'Marcadores', 'Use <b>budget</b> and **budget** and [[budget]] in the text.');
    const control = await create(a, 'Control', 'Before \u0001false\u0002 and \u0002 loose \u0001 real budget.');
    const unrelated = await create(a, 'Only control', 'Nada \u0001aqui\u0002 de\u0003\u0004 especial.');

    expect(matchesOf(await snippetOf(a, 'budget', lookalike.ref))).toEqual(['budget', 'budget', 'budget']);
    expect(textOf(await snippetOf(a, 'budget', lookalike.ref))).toBe('Use budget and budget and [[budget]] in the text.');
    expect(matchesOf(await snippetOf(a, 'budget', control.ref))).toEqual(['budget']);
    expect(textOf(await snippetOf(a, 'budget', control.ref))).toBe('Before false and  loose  real budget.');
    expect(await snippetOf(a, 'especial', unrelated.ref)).toEqual([
      { text: 'Nada aqui de ', match: false },
      { text: 'especial', match: true },
      { text: '.', match: false },
    ]);
    expect(await snippetOf(a, 'false', unrelated.ref)).toBeUndefined();
  });

  it('[core:search-with-excerpt] the snippet is a faithful piece of the description: addresses with &, entities, emoji and accents do not change', async () => {
    const description = 'Veja https://exemplo.com/a?x=1&y=2 a&amp;b com orçamento 😀 e guarda-chuva fim';
    const task = await create(a, 'Referências', description);

    const parts = await snippetOf(a, 'orçamento', task.ref);

    expect(textOf(parts)).toBe(description);
    expect(matchesOf(parts)).toEqual(['orçamento']);
  });

  describe('[core:search-description-50k] the whole description gets into the search and the snippet', () => {
    const fullDescription = (tail: string): string => 'word '.repeat(Math.ceil(DESCRIPTION_MAX_LENGTH / 5)).slice(0, DESCRIPTION_MAX_LENGTH - tail.length) + tail;

    it('[core:search-description-50k] creating with 50,000 characters finds the word at the end, and only the task that has it, and the snippet marks it with an ellipsis at the start', async () => {
      const description = fullDescription(' threshold');
      expect(description).toHaveLength(DESCRIPTION_MAX_LENGTH);
      const long = await create(a, 'Huge Budget', description);
      await create(a, 'Budget without the word', fullDescription(' another'));

      const result = await searchTasks(testDb.db, a.ctx, { q: 'threshold' });

      expect(result.items.map((item) => item.ref)).toEqual([long.ref]);
      const parts = result.items[0]?.snippet;
      expect(matchesOf(parts)).toEqual(['threshold']);
      expect(textOf(parts).startsWith('…')).toBe(true);
      expect(textOf(parts).endsWith(' threshold')).toBe(true);
    });

    it('[core:search-description-50k] a description of 50,001 characters is still a validation error in descriptionMd', async () => {
      expect(await domainErrorOf(create(a, 'Too big', `${fullDescription(' threshold')}x`))).toMatchObject({
        kind: 'validation',
        issues: [{ path: ['descriptionMd'], code: 'too_big' }],
      });
    });

    it('[core:search-description-50k] update_task starts finding the word at the end, and stops finding the one that was removed', async () => {
      const core = createCore(testDb.db);
      const task = await create(a, 'Edited Task', 'Text brief with palavraantiga.');
      expect(await refsFor(a, 'threshold')).toEqual([]);

      const edited = await core.updateTask(
        a.ctx,
        { taskId: task.id, expectedRevision: task.revision, changes: { descriptionMd: fullDescription(' threshold') } },
        randomUUID(),
      );

      expect(edited.replayed).toBe(false);
      expect(await refsFor(a, 'threshold')).toEqual([task.ref]);
      expect(await refsFor(a, 'palavraantiga')).toEqual([]);
      expect(matchesOf(await snippetOf(a, 'threshold', task.ref))).toEqual(['threshold']);
    });

    it('[core:search-description-50k] the recurrence occurrence generated when the task is closed also finds the word at the end', async () => {
      const core = createCore(testDb.db);
      const source = await createTaskViaCore(testDb.db, {
        workspaceId: a.workspaceId,
        actorId: a.actorId,
        listId: a.listId,
        title: 'Huge Routine',
        descriptionMd: fullDescription(' threshold'),
      });
      await core.setTaskRecurrence(a.ctx, source.id, { recurrence: { rule: { kind: 'daily' }, from: 'closed' } }, randomUUID());
      await core.updateTask(a.ctx, { taskId: source.id, expectedRevision: source.revision, changes: { statusId: a.statusIds.closed } }, randomUUID());
      const [row] = await testDb.db.select({ spawned: tasks.recurrenceSpawnedTaskId }).from(tasks).where(eq(tasks.itemId, source.id));
      const spawnedId = String(row?.spawned);

      const result = await searchTasks(testDb.db, a.ctx, { q: 'threshold' });

      expect(result.items.map((item) => item.id).sort()).toEqual([source.id, spawnedId].sort());
      for (const item of result.items) expect(matchesOf(item.snippet)).toEqual(['threshold']);
    });
  });

  describe('[core:excerpt-truncated-in-database] Markdown and HTML that the snippet limit cuts in half', () => {
    const words = (prefix: string, count: number): string => Array.from({ length: count }, (_, index) => `${prefix}${String(index)}`).join(' ');

    async function cleanSnippet(task: { ref: string }): Promise<string> {
      const parts = await snippetOf(a, 'threshold', task.ref);
      expect(matchesOf(parts)).toEqual(['threshold']);
      return textOf(parts);
    }

    it('[core:excerpt-truncated-in-database] a link cut at the start or end of the snippet comes out as text only, with no piece of the address', async () => {
      const startsInside = await create(a, 'Link at the start', `[${words('text', 20)}](https://example.com/long/path) ${words('middle', 3)} threshold ${words('after', 40)}`);
      const endsInside = await create(
        a,
        'Link at the end',
        `${words('before', 40)} threshold ${words('mid', 10)} [text of the link with several words](https://example.com/long/path) ${words('after', 40)}`,
      );

      const start = await cleanSnippet(startsInside);
      expect(start).not.toMatch(/[[\]]|https:/);
      expect(start.startsWith('…text')).toBe(true);
      expect(start).toContain('text19 middle0 middle1 middle2 threshold after0');
      const end = await cleanSnippet(endsInside);
      expect(end).not.toMatch(/[[\]]|https:/);
      expect(end).toContain(`threshold ${words('mid', 10)} text of the link…`);
      expect(end.endsWith('…')).toBe(true);
    });

    it('[core:excerpt-truncated-in-database] the backtick the cut left unpaired comes out, and inline code in full stays as text only', async () => {
      const task = await create(a, 'Backtick', `\`${words('codigo', 20)}\` ${words('middle', 3)} threshold ${words('after', 8)} \`other ${words('codigo', 40)}\``);

      const text = await cleanSnippet(task);

      expect(text).not.toContain('`');
      expect(text.startsWith('…codigo9 ')).toBe(true);
      expect(text).toContain('codigo19 middle0 middle1 middle2 threshold after0');
      expect(text).toContain('after7 other codigo0 ');
    });

    it('[core:excerpt-truncated-in-database] the table row cut by the limit loses its pipes, and the separator row does not become text', async () => {
      const task = await create(a, 'Tabela', `| column a | column b |\n|---|---|\n| ${words('x', 20)} | y |\n| threshold | ${words('after', 40)} |`);

      const text = await cleanSnippet(task);

      expect(text).not.toMatch(/[|]/);
      expect(text).not.toContain('---');
      expect(text.startsWith('…x7 x8 ')).toBe(true);
      expect(text).toContain('x19 y\nthreshold after0 after1');
    });

    it('[core:excerpt-truncated-in-database] the full HTML tag and the one the cut left open come out, and the text inside them stays', async () => {
      const task = await create(a, 'Tag', `<p>${words('before', 40)}</p> <b>threshold</b> <span class="${words('class', 40)}">end</span>`);

      const text = await cleanSnippet(task);

      expect(text).not.toMatch(/[<>]/);
      expect(text.startsWith('…before')).toBe(true);
      expect(text).toContain('before39 threshold');
      expect(text.endsWith('…')).toBe(true);
    });
  });

  it('[core:search-with-excerpt] each result carries its own snippet, in search order, and the empty list stays empty', async () => {
    const inDescription = await create(a, 'Weekly meeting', 'Bring the printed budget');
    const inTitle = await create(a, 'Quarter budget', 'Shared spreadsheet');

    const result = await searchTasks(testDb.db, a.ctx, { q: 'budget' });

    expect(result.items.map((item) => [item.ref, matchesOf(item.snippet)])).toEqual([
      [inTitle.ref, []],
      [inDescription.ref, ['budget']],
    ]);
    expect(result.items[0]?.snippet).toBeNull();
    expect((await searchTasks(testDb.db, a.ctx, { q: 'zzzxyz' })).items).toEqual([]);
  });

  it('[core:search-with-excerpt] archived and deleted items stay out, and the description of another workspace never shows up', async () => {
    const visible = await create(a, 'Visible', 'Winter campaign visible');
    const archived = await create(a, 'Archived one', 'Old winter campaign');
    const deleted = await create(a, 'Deleted one', 'Canceled winter campaign');
    await create(b, 'Of the other one, that side', 'Secret winter campaign');
    await testDb.db.update(items).set({ archivedAt: sql`now()` }).where(eq(items.id, archived.id));
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, deleted.id));

    const result = await searchTasks(testDb.db, a.ctx, { q: 'winter campaign' });

    expect(result.items.map((item) => [item.ref, textOf(item.snippet)])).toEqual([[visible.ref, 'Winter campaign visible']]);
  });
});
