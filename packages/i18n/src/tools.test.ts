import { describe, expect, test } from 'vitest';

import { createTools, type MessageTools } from './tools.ts';

function tasks(tools: MessageTools, count: number, forms: [string, string, string]) {
  const [zero, one, other] = forms;
  const n = tools.number(count);
  return tools.plural(count, { zero, one: `${n} ${one}`, other: `${n} ${other}` });
}

describe('[i18n:plurals]', () => {
  test('[i18n:plurals] pt-BR with 0, 1, 2 and 1.284', () => {
    const tools = createTools('pt-BR');
    expect([0, 1, 2, 1284].map((n) => tasks(tools, n, ['0 tarefas', 'tarefa', 'tarefas']))).toEqual([
      '0 tarefas',
      '1 tarefa',
      '2 tarefas',
      '1.284 tarefas',
    ]);
  });

  test('[i18n:plurals] English with 0, 1, 2 and 1,284', () => {
    const tools = createTools('en-US');
    expect([0, 1, 2, 1284].map((n) => tasks(tools, n, ['No tasks', 'task', 'tasks']))).toEqual([
      'No tasks',
      '1 task',
      '2 tasks',
      '1,284 tasks',
    ]);
  });

  test('[i18n:plurals] without a zero form, 0 follows the language', () => {
    expect(createTools('pt-BR').plural(0, { one: 'singular', other: 'plural' })).toBe('singular');
    expect(createTools('en-US').plural(0, { one: 'singular', other: 'plural' })).toBe('plural');
  });

  test('[i18n:plurals] a language with more forms (pl), and the fallback to other', () => {
    const tools = createTools('pl');
    const forms = { one: 'zadanie', few: 'zadania', many: 'zadań', other: 'zadania (ułamek)' };
    expect([0, 1, 2, 5, 22, 1.5].map((n) => tools.plural(n, forms))).toEqual([
      'zadań',
      'zadanie',
      'zadania',
      'zadań',
      'zadania',
      'zadania (ułamek)',
    ]);
    expect(tools.plural(2, { other: 'x' })).toBe('x');
  });
});

describe('formats of the active language', () => {
  test('numbers, dates, lists and order', () => {
    const portuguese = createTools('pt-BR');
    const english = createTools('en-US');
    const day = new Date(Date.UTC(2026, 9, 27, 12));
    const date = { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' } as const;
    expect(portuguese.date(day, date)).toBe('27/10/2026');
    expect(english.date(day.getTime(), date)).toBe('10/27/2026');
    expect(portuguese.number(0.5, { style: 'percent' })).toBe('50%');
    expect(portuguese.number(1.5)).toBe('1,5');
    expect(portuguese.list(['a', 'b', 'c'])).toBe('a, b e c');
    expect(english.list(['a', 'b'], { type: 'disjunction' })).toBe('a or b');
    expect(['b', 'á', 'a'].sort(portuguese.compare)).toEqual(['a', 'á', 'b']);
  });
});
