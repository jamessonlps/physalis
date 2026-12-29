import { LOCALES, TASK_TYPES, type FilterDraftCondition, type FilterDraftGroup, type FilterDraftNode, type Locale, type TaskType } from '@physalis/contracts';
import { z } from 'zod';
import { APP_ACTION_HEADERS, APP_ACTIONS, type AppAction } from './app-prompts.ts';

const TaskInput = z.looseObject({
  language: z.enum(LOCALES),
  title: z.string(),
  taskType: z.enum(TASK_TYPES),
  parentTitle: z.string().nullable(),
  subtasks: z.array(z.string()),
  checklist: z.array(z.string()),
});

const FilterInput = z.looseObject({
  phrase: z.string(),
  today: z.string(),
  people: z.array(z.looseObject({ id: z.string(), name: z.string(), kind: z.enum(['user', 'agent']), isSelf: z.boolean() })),
  tags: z.array(z.looseObject({ id: z.string(), name: z.string() })),
});

const STEPS: Record<Locale, Record<TaskType, readonly string[]>> = {
  'pt-BR': {
    bug: ['Reproduzir o problema com um caso mínimo.', 'Corrigir a causa, não só o sintoma.', 'Cobrir com um teste que falhava antes.'],
    improvement: ['Descrever o comportamento de hoje e o desejado.', 'Fazer a mudança sem quebrar o que já funciona.', 'Atualizar a documentação que citava o comportamento antigo.'],
    research: ['Listar as perguntas que precisam de resposta.', 'Comparar as opções com um critério medido.', 'Registrar a decisão e o motivo.'],
    milestone: ['Listar o que precisa estar pronto.', 'Marcar quem responde por cada parte.', 'Confirmar o critério de conclusão.'],
    task: ['Entender o pedido e o que muda para quem usa.', 'Fazer a alteração em passos pequenos.', 'Conferir o resultado e avisar quem esperava por isso.'],
  },
  en: {
    bug: ['Reproduce the issue with a minimal case.', 'Fix the root cause, not just the symptom.', 'Cover it with a test that used to fail.'],
    improvement: ['Describe the current and desired behavior.', 'Make the change without breaking what already works.', 'Update the documentation that mentioned the old behavior.'],
    research: ['List the questions that need answers.', 'Compare the options with a measured criterion.', 'Record the decision and the reason.'],
    milestone: ['List what needs to be done.', 'Assign an owner to each part.', 'Confirm the completion criterion.'],
    task: ['Understand the request and what changes for users.', 'Make the change in small steps.', 'Check the result and let anyone waiting know.'],
  },
};

const DONE: Record<Locale, Record<TaskType, string>> = {
  'pt-BR': {
    bug: 'o problema não acontece mais e há um teste que o cobre.',
    improvement: 'o novo comportamento está no ar e a documentação bate com ele.',
    research: 'a decisão está escrita, com o motivo e as opções descartadas.',
    milestone: 'todos os itens estão concluídos e o critério foi conferido.',
    task: 'o resultado foi conferido e ninguém mais espera por esta tarefa.',
  },
  en: {
    bug: 'the issue no longer happens and a test covers it.',
    improvement: 'the new behavior is live and the documentation matches it.',
    research: 'the decision is written down, with the reason and discarded options.',
    milestone: 'all items are done and the criterion has been checked.',
    task: 'the result has been checked and nobody else is waiting on this task.',
  },
};

const DESCRIPTION_LABELS: Record<Locale, { readonly context: (parent: string) => string; readonly whatToDo: string; readonly doneWhen: string }> = {
  'pt-BR': {
    context: (parent) => ` Faz parte de “${parent}”.`,
    whatToDo: '**O que fazer**',
    doneWhen: '**Pronto quando**',
  },
  en: {
    context: (parent) => ` Part of “${parent}”.`,
    whatToDo: '**What to do**',
    doneWhen: '**Done when**',
  },
};

function sentence(text: string): string {
  const trimmed = text.trim().replace(/[.:;]+$/, '');
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function fakeDescription(task: z.infer<typeof TaskInput>): string {
  const labels = DESCRIPTION_LABELS[task.language];
  const own = task.subtasks.length > 0 ? task.subtasks : task.checklist;
  const steps = own.length > 0 ? own.map((item) => `${sentence(item)}.`) : STEPS[task.language][task.taskType];
  const context = task.parentTitle === null || task.parentTitle === '' ? '' : labels.context(task.parentTitle);
  const markdown = [`${sentence(task.title)}.${context}`, '', labels.whatToDo, '', ...steps.map((step) => `- ${step}`), '', `${labels.doneWhen} ${DONE[task.language][task.taskType]}`].join('\n');
  return JSON.stringify({ markdown });
}

function subtaskProposals(language: Locale, subject: string): Record<TaskType, readonly string[]> {
  if (language === 'en') {
    return {
      bug: [`Reproduce: ${subject}`, 'Find the root cause', 'Fix and cover with a test', 'Check in another sample list'],
      improvement: [`Describe desired behavior: ${subject}`, 'Implement the change', 'Update the documentation', 'Check in both themes'],
      research: [`List the questions: ${subject}`, 'Compare the options', 'Write the decision'],
      milestone: ['List the remaining items', 'Assign an owner to each one', 'Confirm the completion criterion'],
      task: [`Understand the request: ${subject}`, 'Make the change', 'Check the result'],
    };
  }
  return {
    bug: [`Reproduzir: ${subject}`, 'Achar a causa', 'Corrigir e cobrir com um teste', 'Conferir em outra lista de exemplo'],
    improvement: [`Descrever o comportamento desejado: ${subject}`, 'Implementar a mudança', 'Atualizar a documentação', 'Conferir nos dois temas'],
    research: [`Listar as perguntas: ${subject}`, 'Comparar as opções', 'Escrever a decisão'],
    milestone: ['Listar os itens que faltam', 'Marcar quem responde por cada um', 'Conferir o critério de conclusão'],
    task: [`Entender o pedido: ${subject}`, 'Fazer a alteração', 'Conferir o resultado'],
  };
}

function fakeSubtasks(task: z.infer<typeof TaskInput>): string {
  const subject = task.title.replace(/[.:;]+$/, '');
  const proposals = subtaskProposals(task.language, subject);
  const taken = new Set(task.subtasks.map((title) => title.toLowerCase()));
  return JSON.stringify({ titles: proposals[task.taskType].filter((title) => !taken.has(title.toLowerCase())) });
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const condition = (field: FilterDraftCondition['field'], operator: FilterDraftCondition['operator'], value: FilterDraftCondition['value']): FilterDraftCondition => ({ field, operator, value });

function fakeFilter(input: z.infer<typeof FilterInput>): string {
  const text = normalize(input.phrase);
  const has = (pattern: RegExp): boolean => pattern.test(text);

  const urgency: FilterDraftNode[] = [];
  const priorities: string[] = [];
  if (has(/\burgent/)) priorities.push('urgent');
  if (has(/\bhigh\b|\bhigh priority\b/)) priorities.push('high');
  if (has(/\bno priority\b/)) priorities.push('none');
  if (priorities.length > 0) urgency.push(condition('priority', 'in', priorities));
  if (has(/\boverdue\b|\blate\b/)) urgency.push(condition('due', 'overdue', null));
  if (has(/\bdue today\b|\bfor today\b/)) urgency.push(condition('due', 'on', input.today));

  const rest: FilterDraftNode[] = [];
  const types: string[] = [];
  if (has(/\bbugs?\b/)) types.push('bug');
  if (has(/\bimprovements?\b/)) types.push('improvement');
  if (has(/\bresearch\b/)) types.push('research');
  if (has(/\bmilestones?\b/)) types.push('milestone');
  if (types.length > 0) rest.push(condition('type', 'in', types));

  if (has(/\bunassigned\b|\bno assignee\b|\bno owner\b/)) {
    rest.push(condition('assignee', 'empty', null));
  } else {
    const people = input.people
      .filter((person) =>
        person.isSelf
          ? has(/\bmy\b|\bmine\b/)
          : has(new RegExp(`\\b${escapeRegExp(normalize(person.name.split(' ').slice(0, 1).join('')))}\\b`)),
      )
      .map((person) => person.id);
    if (has(/\bfrom agents?\b|\bby agents?\b|\bassigned to agents?\b|\bof agents?\b/)) {
      people.push(...input.people.filter((person) => person.kind === 'agent').map((person) => person.id));
    }
    if (people.length > 0) rest.push(condition('assignee', 'in', [...new Set(people)]));
  }

  if (has(/\bunblocked\b|\bnot blocked\b|\bfree\b/)) rest.push(condition('blocked', 'no', null));
  else if (has(/\bblocked\b/)) rest.push(condition('blocked', 'yes', null));

  if (has(/\bcompleted\b|\bdone\b|\bclosed\b|\bfinished\b/)) rest.push(condition('status-group', 'in', ['closed']));
  else if (has(/\bin progress\b|\bactive\b/)) rest.push(condition('status-group', 'in', ['active']));
  else if (has(/\bopen\b|\bpending\b/)) rest.push(condition('status-group', 'not-in', ['closed']));

  const tagIds = input.tags.filter((tag) => has(new RegExp(`\\b${escapeRegExp(normalize(tag.name))}\\b`))).map((tag) => tag.id);
  if (tagIds.length > 0) rest.push(condition('tag', 'in', tagIds));

  const quoted = /["“]([^"”]+)["”]/.exec(input.phrase);
  if (quoted?.[1] !== undefined && quoted[1] !== '') rest.push(condition('title', 'contains', quoted[1]));

  const urgencyNodes: FilterDraftNode[] = urgency.length > 1 && has(/\bor\b/) ? [{ combinator: 'or', children: urgency }] : urgency;
  const children = [...urgencyNodes, ...rest];
  const filter: FilterDraftGroup | null = children.length === 0 ? null : { combinator: 'and', children };
  return JSON.stringify({ filter });
}

export function appActionOf(system: string): AppAction | null {
  const firstLine = system.split('\n', 1)[0];
  return APP_ACTIONS.find((action) => APP_ACTION_HEADERS[action] === firstLine) ?? null;
}

export function fakeAppAnswer(system: string, user: string): string | null {
  const action = appActionOf(system);
  if (action === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(user);
  } catch {
    return 'no context';
  }
  if (action === 'filter') {
    const input = FilterInput.safeParse(raw);
    return input.success ? fakeFilter(input.data) : 'no context';
  }
  const task = TaskInput.safeParse(raw);
  if (!task.success) return 'no context';
  return action === 'description' ? fakeDescription(task.data) : fakeSubtasks(task.data);
}
