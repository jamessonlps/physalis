import type { SnippetPart } from '@physalis/contracts';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTask } from '../../tasks/index.ts';
import { searchTasks } from './search-tasks.ts';

let testDb: TestDb;
let a: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  a = await createCoreFixture(testDb.db, 'Workspace of the inflections');
});

let keyCounter = 0;

async function create(title: string, descriptionMd = '') {
  keyCounter += 1;
  return createTask(testDb.db, a.ctx, { listId: a.listId, title, descriptionMd }, `flexao-${String(keyCounter)}`);
}

async function refsFor(q: string): Promise<string[]> {
  return (await searchTasks(testDb.db, a.ctx, { q })).items.map((item) => item.ref);
}

const matchesOf = (parts: SnippetPart[] | null | undefined): string[] => (parts ?? []).filter((part) => part.match).map((part) => part.text);

describe('[core:search-inflections] the query finds the other inflection that the stemmer does not join', () => {
  it('[core:search-inflections] "ação" finds "ações" and the reverse, and "organização" finds "organizações" and the reverse, in the title and in the description', async () => {
    const singular = await create('Revisar a ação de lançamento', 'A organização do evento');
    const plural = await create('Revisar as ações do trimestre', 'As organizações parceiras');
    const unrelated = await create('Revisar o contrato', 'Nada a ver com as palavras da busca');

    for (const q of ['ação', 'ações', 'AÇÃO', 'Ações']) expect((await refsFor(q)).sort()).toEqual([singular.ref, plural.ref].sort());
    for (const q of ['organização', 'organizações']) expect((await refsFor(q)).sort()).toEqual([singular.ref, plural.ref].sort());
    expect((await refsFor('ação')).includes(unrelated.ref)).toBe(false);
  });

  it('[core:search-inflections] "pão" finds "pães" and "cidadão" finds "cidadãos", both ways', async () => {
    const bread = await create('Comprar pão', 'O cidadão pediu');
    const breads = await create('Comprar pães', 'Os cidadãos pediram');

    for (const q of ['pão', 'pães']) expect((await refsFor(q)).sort()).toEqual([bread.ref, breads.ref].sort());
    for (const q of ['cidadão', 'cidadãos']) expect((await refsFor(q)).sort()).toEqual([bread.ref, breads.ref].sort());
  });

  it('[core:search-inflections] the snippet marks the form that is in the description ("ações"), not the one from the query', async () => {
    const task = await create('Plano', 'Revisar com calma as ações previstas para o trimestre que vem.');

    const result = await searchTasks(testDb.db, a.ctx, { q: 'ação' });

    expect(result.items.map((item) => item.ref)).toEqual([task.ref]);
    expect(matchesOf(result.items[0]?.snippet)).toEqual(['ações']);
  });

  it('[core:search-inflections] an excluded word ("-ação") leaves in the singular and in the plural, and the one without accents ("acao") gets no variant', async () => {
    const withSingular = await create('Relatório da ação');
    const withPlural = await create('Relatório das ações');

    const without = await create('Relatório da equipe');

    expect(await refsFor('relatório -ação')).toEqual([without.ref]);
    expect(await refsFor('relatório -ações')).toEqual([without.ref]);
    expect((await refsFor('ação -equipe')).sort()).toEqual([withSingular.ref, withPlural.ref].sort());
    expect(await refsFor('acao')).toEqual([withSingular.ref]);
    expect(await refsFor('acoes')).toEqual([withPlural.ref]);
  });

  it('[core:search-inflections] the pair "papel"/"papéis" is outside the rule (only "ão", "ões", "ães" and "ãos"): "papel" does not find "papéis"', async () => {
    const singular = await create('Trocar o papel');
    const plural = await create('Trocar os papéis');

    expect(await refsFor('papel')).toEqual([singular.ref]);
    expect(await refsFor('papéis')).toEqual([plural.ref]);
  });

  it('[core:search-inflections] the cursor from one page to the next stays valid: no task repeated or skipped', async () => {
    const created = [];
    for (let index = 0; index < 5; index += 1) {
      created.push(await create(index % 2 === 0 ? `Revisar a ação ${String(index)}` : `Revisar as ações ${String(index)}`));
    }

    const first = await searchTasks(testDb.db, a.ctx, { q: 'ação', limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await searchTasks(testDb.db, a.ctx, { q: 'ação', limit: 2, ...(first.nextCursor === null ? {} : { cursor: first.nextCursor }) });
    expect(second.items).toHaveLength(2);
    expect(second.nextCursor).not.toBeNull();
    const third = await searchTasks(testDb.db, a.ctx, { q: 'ação', limit: 2, ...(second.nextCursor === null ? {} : { cursor: second.nextCursor }) });

    const refs = [...first.items, ...second.items, ...third.items].map((item) => item.ref);
    expect(third.nextCursor).toBeNull();
    expect(refs.sort()).toEqual(created.map((task) => task.ref).sort());
    expect(new Set(refs).size).toBe(5);
  });
});
