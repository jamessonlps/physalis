import type { SnippetPart } from '@physalis/contracts';
import { createLogger } from '@physalis/telemetry';
import { createCoreFixture, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseSnippet, SnippetFormatError, type RawSnippet } from '../domain/search-snippet.ts';
import { createCore } from '../../../create-core.ts';
import { searchTasks } from './search-tasks.ts';
import type { SnippetSeam } from './search-snippets.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the passage');
});

async function create(title: string, descriptionMd: string) {
  return (await createCore(testDb.db).createTask(fx.ctx, { listId: fx.listId, title, descriptionMd }, randomUUID())).response;
}

async function snippetOf(q: string, ref: string): Promise<SnippetPart[] | null | undefined> {
  const result = await searchTasks(testDb.db, fx.ctx, { q });
  return result.items.find((item) => item.ref === ref)?.snippet;
}

const textOf = (parts: SnippetPart[] | null | undefined): string => (parts ?? []).map((part) => part.text).join('');
const matchesOf = (parts: SnippetPart[] | null | undefined): string[] => (parts ?? []).filter((part) => part.match).map((part) => part.text);
const words = (count: number, prefix = 'word'): string => Array.from({ length: count }, (_, index) => `${prefix}${String(index)}`).join(' ');

describe('[core:excerpt-degrades] Markdown and punctuation in the snippet, and degradation', () => {
  it('[core:excerpt-degrades] the Markdown leaves the snippet (heading, emphasis, code, link, list) and the marked term and the accents stay', async () => {
    const task = await create(
      'Notes',
      '# Meeting\n\nWe discussed the **résumé** of the *work*, with `code` and [the plan](https://example.com/a_b) at the café.\n\n- [ ] review\n- [x] send',
    );

    const parts = await snippetOf('résumé', task.ref);

    expect(textOf(parts)).toBe('Meeting\n\nWe discussed the résumé of the work, with code and the plan at the café.\n\nreview\nsend');
    expect(matchesOf(parts)).toEqual(['résumé']);
  });

  it('[core:excerpt-degrades] the term inside a link, a heading or a list item stays marked, with just the text', async () => {
    const link = await create('A', 'See the [final script](https://example.com/script) today.');
    const heading = await create('B', '## Script of the event\nDetails.');
    const item = await create('C', '- [ ] close the script\n- another thing');

    expect(textOf(await snippetOf('script', link.ref))).toBe('See the final script today.');
    expect(matchesOf(await snippetOf('script', link.ref))).toEqual(['script']);
    expect(textOf(await snippetOf('script', heading.ref))).toBe('Script of the event\nDetails.');
    expect(matchesOf(await snippetOf('script', heading.ref))).toEqual(['Script']);
    expect(textOf(await snippetOf('script', item.ref))).toBe('close the script\nanother thing');
  });

  it('[core:excerpt-degrades] the final punctuation of the cut sentence stays when the original text has it right after, with or without emphasis closing it', async () => {
    const period = await create('P1', `${words(40)} final term.`);
    const emphasis = await create('P2', `${words(40)} the **term**!`);
    const question = await create('P3', `${words(40)} could it be _term_?`);
    const closing = await create('P4', `${words(40)} (see the term), after.`);

    expect(textOf(await snippetOf('term', period.ref)).endsWith('final term.')).toBe(true);
    expect(textOf(await snippetOf('term', emphasis.ref)).endsWith('the term!')).toBe(true);
    expect(textOf(await snippetOf('term', question.ref)).endsWith('could it be term?')).toBe(true);
    expect(textOf(await snippetOf('term', closing.ref))).toContain('(see the term),');
    expect(textOf(await snippetOf('term', period.ref)).startsWith('…')).toBe(true);
  });

  it('[core:excerpt-degrades] if the text goes on after the punctuation, the ellipsis comes after it; without punctuation, right after the word', async () => {
    const more = await create('M1', `Here the final term. ${words(60, 'after')}`);
    const plain = await create('M2', `Here the term ${words(60, 'next')}`);

    const withPunctuation = textOf(await snippetOf('term', more.ref));
    const without = textOf(await snippetOf('term', plain.ref));

    expect(withPunctuation.startsWith('Here the final term.')).toBe(true);
    expect(withPunctuation.endsWith('…')).toBe(true);
    expect(without.startsWith('Here the term next0')).toBe(true);
    expect(without.endsWith('…')).toBe(true);
    expect(without).not.toContain('term…');
  });

  it('[core:excerpt-degrades] the punctuation does not duplicate the ellipsis when the original text already ends in an ellipsis', async () => {
    const task = await create('R', `${words(40)} term… ${words(40, 'more')}`);

    const text = textOf(await snippetOf('term', task.ref));

    expect(text).toContain('term…');
    expect(text).not.toContain('……');
  });

  it('[core:excerpt-degrades] malformed ts_headline output becomes a null snippet only in the affected item: the rest of the search goes on, with the fields and the order as usual', async () => {
    const good = await create('Good Contract', 'The contract was signed.');
    const bad = await create('Bad Contract', 'The broken contract does not go out.');
    const lines: string[] = [];
    const parsed: string[] = [];
    const seam: SnippetSeam = {
      parse: (raw: RawSnippet) => {
        parsed.push(raw.headline);
        if (raw.headline.includes('broken')) throw new SnippetFormatError();
        return parseSnippet(raw);
      },
      logger: createLogger({ destination: { write: (line) => lines.push(line) } }),
    };

    const result = await searchTasks(testDb.db, fx.ctx, { q: 'contract' }, seam);

    const byRef = new Map(result.items.map((item) => [item.ref, item]));
    expect(result.items).toHaveLength(2);
    expect(byRef.get(bad.ref)).toMatchObject({ title: 'Bad Contract', snippet: null });
    expect(matchesOf(byRef.get(good.ref)?.snippet)).toEqual(['contract']);
    expect(parsed).toHaveLength(2);
    expect(lines).toHaveLength(1);
  });

  it('[core:excerpt-degrades] the degradation logs one fixed-text line, with no title, description, term or snippet', async () => {
    await create('Secret Title of the contract', 'Confidential Description of the broken contract.');
    const lines: string[] = [];
    const seam: SnippetSeam = {
      parse: () => {
        throw new SnippetFormatError();
      },
      logger: createLogger({ destination: { write: (line) => lines.push(line) } }),
    };

    const result = await searchTasks(testDb.db, fx.ctx, { q: 'contract' }, seam);

    expect(result.items.map((item) => item.snippet)).toEqual([null]);
    expect(lines).toHaveLength(1);
    const line: unknown = JSON.parse(lines[0] ?? '{}');
    expect(line).toMatchObject({ level: 'warn', feature: 'search', msg: 'malformed search snippet: the result goes on without a snippet' });
    for (const secret of ['secreto', 'confidential', 'contract', 'broken']) expect(lines[0]).not.toContain(secret);
  });

  it('[core:excerpt-degrades] only the items on the page go through the parser: the extra task read to know about the next page does not', async () => {
    for (let index = 0; index < 5; index += 1) await create(`Task ${String(index)}`, 'Text with the searched term.');
    let calls = 0;
    const seam: SnippetSeam = {
      parse: (raw) => {
        calls += 1;
        return parseSnippet(raw);
      },
      logger: createLogger({ destination: { write: () => undefined } }),
    };

    const page = await searchTasks(testDb.db, fx.ctx, { q: 'term', limit: 2 }, seam);

    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    expect(calls).toBe(2);
    expect(page.items.every((item) => item.snippet !== null)).toBe(true);
  });

  it('[core:excerpt-degrades] an error that is not from a malformed snippet is not swallowed: the search fails as a PersistenceError', async () => {
    await create('Contract', 'The contract.');
    const seam: SnippetSeam = {
      parse: () => {
        throw new Error('another failure');
      },
      logger: createLogger({ destination: { write: () => undefined } }),
    };

    await expect(searchTasks(testDb.db, fx.ctx, { q: 'contract' }, seam)).rejects.toBeInstanceOf(PersistenceError);
  });
});
