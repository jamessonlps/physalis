import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const NUMBERS = new Set(['count', 'open', 'archived', 'subtasks', 'operations', 'tasks', 'kept', 'removed', 'closed', 'total', 'loaded', 'max', 'shown', 'restored']);

const PARAMETERS = (count: number) =>
  new Proxy(
    {},
    {
      get: (_target, key) => {
        if (typeof key !== 'string') return undefined;
        if (key === 'items' || key === 'parts') return ['x'];
        if (key === 'target') return 'field';
        if (key === 'action') return 'save';
        return NUMBERS.has(key) ? count : 'x';
      },
    },
  );

const load = (locale: (typeof LOCALE_IDS)[number]) => loadCatalog(LOCALES[locale], LOCALES.en);

describe('[i18n:lists-en] the messages of lists, organize and my work', () => {
  it.each(LOCALE_IDS)('[i18n:lists-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await load(locale);
    const messages: [string, unknown][] = [...Object.entries(catalog.lists), ...Object.entries(catalog.organize), ...Object.entries(catalog.myWork)];

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });

  it('[i18n:lists-en] composes the counted phrases in English', async () => {
    const { organize, myWork, lists } = await load('en');

    expect([0, 1, 2].map((count) => organize.tasksMoved({ count }))).toEqual(['0 tasks moved', '1 task moved', '2 tasks moved']);
    expect([0, 1, 2].map((count) => organize.tagUse({ count }))).toEqual(['No tasks', '1 task', '2 tasks']);
    expect([1, 2].map((count) => organize.kept({ count }))).toEqual(['1 task changed later and was left as is.', '2 tasks changed later and were left as is.']);
    expect(organize.usage({ open: 0, archived: 0 })).toBe('No tasks');
    expect(organize.usage({ open: 1, archived: 0 })).toBe('1 task');
    expect(organize.usage({ open: 0, archived: 2 })).toBe('2 archived');
    expect(organize.usage({ open: 3, archived: 1 })).toBe('3 tasks and 1 archived');
    expect(organize.tasksUseStatus({ count: 1, archived: 1 })).toBe('1 task uses this status (1 archived). Choose where they go before deleting.');
    expect(organize.tasksUseStatus({ count: 2, archived: 0 })).toBe('2 tasks use this status. Choose where they go before deleting.');
    expect(organize.replacementMove({ open: 2, archived: 1, from: 'Doing', to: 'Script' })).toBe('2 tasks and 1 archived from Doing go to Script');
    expect(organize.replacementMove({ open: 1, archived: 0, from: 'Review', to: 'Edit' })).toBe('1 task from Review goes to Edit');
    expect(organize.replacementMove({ open: 0, archived: 2, from: 'Review', to: 'Edit' })).toBe('2 archived tasks from Review go to Edit');
    expect(organize.moveSummary({ count: 1, subtasks: 0 })).toBe('The task moves to the new list');
    expect(organize.moveSummary({ count: 2, subtasks: 0 })).toBe('2 selected tasks move to the new list');
    expect(organize.moveSummary({ count: 2, subtasks: 1 })).toBe('2 selected tasks and 1 subtask move together');
    expect(organize.promoteDescription({ ref: 'TASK-2', parent: 'TASK-1' })).toBe('TASK-2 stops being a subtask of TASK-1 and becomes a task in the list, with the same status, ref, and history.');
    expect(organize.promoteDescription({ ref: 'TASK-2', parent: null })).toBe('TASK-2 stops being a subtask and becomes a task in the list, with the same status, ref, and history.');
    expect(organize.alreadyInList({ count: 2 })).toBe('The tasks are already in this list. Choose another.');
    expect(organize.historyKept({ count: 2 })).toContain("they're locked");
    expect(organize.moveButton({ count: 1 })).toBe('Move task');
    expect(organize.deleteUsedTag({ count: 1 })).toContain('the task that uses it');
    expect(organize.deleteUsedTag({ count: 3 })).toContain('the 3 tasks that use it');
    expect(organize.tasksGoTo({ count: 1 })).toContain('The task goes to');
    expect(organize.tasksGoTo({ count: 2 })).toContain('The 2 tasks go to');
    expect(organize.tagWriteFailed({ action: 'delete' })).toBe("Couldn't delete the tag. Nothing was changed; try again.");
    expect(organize.partlyRestored({ restored: 1, total: 2 })).toBe('1 of 2 tasks came back');
    expect([0, 1, 2].map((count) => myWork.overdueCount({ count }))).toEqual(['0 overdue', '1 overdue', '2 overdue']);
    expect(myWork.summary({ parts: '1 overdue and 2 for the week' })).toBe('1 overdue and 2 for the week, across all lists.');
    expect(lists.withoutCopySuffix({ name: 'My view (copy 2)' })).toBe('My view');
  });

  it('[i18n:lists-en] keeps the Portuguese phrases, with zero written as a plural', async () => {
    const { organize, myWork, lists } = await load('pt-BR');

    expect([[], ['Baixa'], ['Baixa', 'Alta', 'Normal']].map((items) => lists.noneOf({ items }))).toEqual(['', 'Baixa', 'Baixa, Alta nem Normal']);
    expect(organize.usage({ open: 2, archived: 0 })).toBe('2 tarefas');

    expect([0, 1, 2].map((count) => organize.tasksMoved({ count }))).toEqual(['0 tarefas movidas', '1 tarefa movida', '2 tarefas movidas']);
    expect([0, 1, 2].map((count) => organize.tagUse({ count }))).toEqual(['Nenhuma tarefa', '1 tarefa', '2 tarefas']);
    expect([1, 2].map((count) => organize.kept({ count }))).toEqual(['1 tarefa mudou depois e ficou como está.', '2 tarefas mudaram depois e ficaram como estão.']);
    expect(organize.usage({ open: 0, archived: 0 })).toBe('Nenhuma tarefa');
    expect(organize.usage({ open: 0, archived: 2 })).toBe('2 arquivadas');
    expect(organize.usage({ open: 1284, archived: 1 })).toBe('1.284 tarefas e 1 arquivada');
    expect(organize.tasksUseStatus({ count: 2, archived: 1 })).toBe('2 tarefas usam este status (1 arquivada). Escolha para onde elas vão antes de excluir.');
    expect(organize.replacementMove({ open: 2, archived: 1, from: 'Fazendo', to: 'Roteiro' })).toBe('2 tarefas e 1 arquivada de Fazendo vão para Roteiro');
    expect(organize.replacementMove({ open: 1, archived: 0, from: 'Revisão', to: 'Edição' })).toBe('1 tarefa de Revisão vai para Edição');
    expect(organize.replacementMove({ open: 0, archived: 2, from: 'Revisão', to: 'Edição' })).toBe('2 tarefas arquivadas de Revisão vão para Edição');
    expect(organize.moveSummary({ count: 1, subtasks: 0 })).toBe('A tarefa vai para a nova lista');
    expect(organize.moveSummary({ count: 2, subtasks: 1 })).toBe('2 tarefas selecionadas e 1 subtarefa vão juntas');
    expect(organize.promoteDescription({ ref: 'TASK-2', parent: null })).toBe('TASK-2 deixa de ser subtarefa e passa a ser uma tarefa da lista, com o mesmo status, a mesma ref e o histórico.');
    expect(organize.tagWriteFailed({ action: 'create' })).toBe('Não foi possível criar a etiqueta. Nada foi alterado; tente de novo.');
    expect(organize.fieldWriteFailed({ action: 'delete' })).toBe('Não foi possível excluir o campo. Nada foi alterado; tente de novo.');
    expect(organize.partlyRestored({ restored: 1, total: 1 })).toBe('1 de 1 tarefa voltou');
    expect([0, 1, 2].map((count) => myWork.doneCount({ count }))).toEqual(['0 concluídas', '1 concluída', '2 concluídas']);
  });
});
