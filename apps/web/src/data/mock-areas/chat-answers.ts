import type { ChatCitation, ChatContextItem, ChatTaskItem, ChatToolCall } from '@physalis/ui';

import { DOC_CITATION } from './seed/chat';
import { normalize } from '../normalize-text';
import { actorOf, listOf, statusOf, taskByRef } from './selectors/base';
import { searchTasks } from './selectors/search';
import type { AppState, TaskRecord } from './engine/types';

export interface AnswerPlan {
  toolCalls: Omit<ChatToolCall, 'status'>[];
  markdown: string;
  citations?: ChatCitation[];
  tasks?: ChatTaskItem[];
  unsupportedClaims?: number;
  followUps?: string[];
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'from', 'do', 'does', 'of', 'in', 'at', 'on', 'one', 'or', 'and', 'that', 'which', 'what', 'how', 'to', 'by', 'with',
  'without', 'about', 'has', 'have', 'is', 'are', 'was', 'me', 'my', 'mine', 'our', 'tell', 'list', 'show', 'cite', 'sources', 'please',
  'need', 'want',
]);

function isOpen(state: AppState, task: TaskRecord): boolean {
  return statusOf(listOf(state, task.listId), task.statusId).group !== 'closed';
}

function taskItem(state: AppState, task: TaskRecord): ChatTaskItem {
  const status = statusOf(listOf(state, task.listId), task.statusId);
  return {
    ref: task.ref,
    title: task.title,
    statusName: status.name,
    statusGroup: status.group,
    priority: task.priority,
    ...(task.assigneeId === null ? {} : { assigneeName: actorOf(state, task.assigneeId).name }),
    ...(task.dueDate === null ? {} : { dueDate: task.dueDate }),
  };
}

function excerptOf(task: TaskRecord): string {
  const plain = task.descriptionMd
    .replace(/^\s*(?:[-*+]|#+|>|\d+\.)\s+/gm, '')
    .replace(/[*_`|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain === '' ? task.title : plain.length > 220 ? `${plain.slice(0, 220).trimEnd()}…` : plain;
}

function citationFor(state: AppState, task: TaskRecord, n: number): ChatCitation {
  return {
    n,
    kind: 'task',
    ref: task.ref,
    title: task.title,
    revision: task.revision,
    excerpt: excerptOf(task),
    where: `${actorOf(state, task.createdBy).name} created; ${listOf(state, task.listId)?.name ?? ''}`.replace(/; $/, ''),
  };
}

function visibleTasks(state: AppState): TaskRecord[] {
  return Object.values(state.tasks).filter((task) => !task.archived);
}

function plural(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

function contextTasks(state: AppState, context: ChatContextItem[]): TaskRecord[] {
  return context
    .filter((item) => item.kind === 'task')
    .map((item) => (item.hint === undefined ? undefined : taskByRef(state, item.hint)))
    .filter((task) => task !== undefined);
}

function unassigned(state: AppState, question: string): AnswerPlan {
  const lists = state.lists.filter((list) => normalize(question).includes(normalize(list.name)));
  const found = visibleTasks(state)
    .filter((task) => task.assigneeId === null && isOpen(state, task))
    .filter((task) => lists.length === 0 || lists.some((list) => list.id === task.listId))
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.position - b.position);
  const where = lists.length === 0 ? 'in your lists' : `in ${lists.map((list) => list.name).join(' and ')}`;
  const shown = found.slice(0, 6);
  const first = shown[0];
  return {
    toolCalls: [
      { id: 'q1', kind: 'search', label: 'Searched tasks for "no assignee"', resultCount: found.length },
      ...(lists.length > 0 ? [{ id: 'q2', kind: 'read' as const, label: `Read ${lists.length === 1 ? 'the list' : 'the lists'} ${lists.map((list) => list.name).join(' and ')}` }] : []),
    ],
    markdown:
      found.length === 0
        ? `No open task ${where} has no assignee.`
        : `${found.length === 1 ? 'There is **1 open task**' : `There are **${String(found.length)} open tasks**`} ${where} with no assignee.${
            first?.dueDate ? ` **${first.ref}** has the closest date, ${first.dueDate < state.today ? 'and is already past the deadline' : 'and has not been assigned yet'}.` : ''
          }${found.length > shown.length ? `\n\nThese are the first ${String(shown.length)}.` : ''}`,
    tasks: shown.map((task) => taskItem(state, task)),
    followUps: found.length === 0 ? ["What's due this week?"] : ['Assign all to Claude Code', 'Split each one into subtasks', 'Create a project update'],
  };
}

function due(state: AppState): AnswerPlan {
  const limit = new Date(state.today);
  limit.setDate(limit.getDate() + 7);
  const limitIso = limit.toISOString().slice(0, 10);
  const found = visibleTasks(state)
    .filter((task) => task.dueDate !== null && task.dueDate <= limitIso && isOpen(state, task))
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.position - b.position);
  const overdue = found.filter((task) => (task.dueDate ?? '') < state.today).length;
  const shown = found.slice(0, 6);
  return {
    toolCalls: [
      { id: 'q1', kind: 'search', label: 'Searched tasks for "due this week"', resultCount: found.length },
      { id: 'q2', kind: 'read', label: `Read ${plural(shown.length, 'task', 'tasks')}` },
    ],
    markdown:
      found.length === 0
        ? 'Nothing is due in the next seven days.'
        : `Coming due in the next seven days: **${plural(found.length, 'task', 'tasks')}**${
            overdue > 0 ? `, and **${String(overdue)}** ${overdue === 1 ? 'is already' : 'are already'} past the deadline` : ''
          }. ${found.length > shown.length ? `Here are the ${String(shown.length)} most urgent:` : 'From most to least urgent:'}`,
    tasks: shown.map((task) => taskItem(state, task)),
    followUps: ['Only the ones with no assignee', 'Move the overdue ones to tomorrow'],
  };
}

function hybrid(state: AppState): AnswerPlan {
  const p95 = taskByRef(state, 'TASK-130');
  const citationsRef = taskByRef(state, 'TASK-135');
  const citations: ChatCitation[] = [DOC_CITATION];
  if (p95) citations.push(citationFor(state, p95, 2));
  if (citationsRef) citations.push(citationFor(state, citationsRef, citations.length + 1));
  const markerP95 = p95 ? ' [2]' : '';
  const markerRef = citationsRef ? ` [${String(citations.length)}]` : '';
  return {
    toolCalls: [
      { id: 'q1', kind: 'search', label: 'Searched docs for "hybrid search"', resultCount: 1 },
      { id: 'q2', kind: 'search', label: 'Searched "p95 lexical search" in tasks', resultCount: p95 ? 1 : 0 },
      { id: 'q3', kind: 'read', label: 'Read TASK-135' },
    ],
    markdown: [
      'The search runs **two layers at the same time** and merges the results [1]:',
      '',
      '- the **lexical** one, which uses the Postgres text index and never depends on embeddings [1];',
      '- the **vector** one, which compares the question embedding with the passages.',
      '',
      `Fusion is by Reciprocal Rank Fusion. Before turning it on, the p95 of the lexical one still has to be measured${markerP95}. Each answer carries the ref, the revision and the passage read${markerRef}.`,
      '',
      'To see the vector distance, the query looks like this:',
      '',
      '```sql',
      'select item_id, 1 - (embedding <=> $1) as score',
      'from chunks',
      'where workspace_id = $2',
      'order by embedding <=> $1',
      'limit 8;',
      '```',
      '',
      'The limit of 8 passages is my suggestion, with no source in the items checked.',
    ].join('\n'),
    citations,
    unsupportedClaims: 1,
    followUps: ['Compare with lexical search only', 'List the tasks that depend on this'],
  };
}

function changes(state: AppState): AnswerPlan {
  const since = new Date(new Date(state.now).getTime() - 36 * 3_600_000).toISOString();
  const touched = new Map<string, TaskRecord>();
  for (const entry of state.activity) {
    if (entry.at < since || entry.kind === 'content') continue;
    const task = state.tasks[entry.taskId];
    if (task && !task.archived) touched.set(task.id, task);
  }
  const found = [...touched.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const shown = found.slice(0, 5);
  return {
    toolCalls: [
      { id: 'q1', kind: 'search', label: 'Searched recent task changes', resultCount: found.length },
    ],
    markdown:
      found.length === 0
        ? 'Nothing changed in your lists since yesterday.'
        : `Changed since yesterday: **${plural(found.length, 'task', 'tasks')}**. The most recent:`,
    tasks: shown.map((task) => taskItem(state, task)),
    followUps: ['Which of these have no assignee?'],
  };
}

function search(state: AppState, question: string, context: ChatContextItem[]): AnswerPlan {
  const terms = normalize(question)
    .split(/[^a-z0-9-]+/)
    .filter((term) => term.length > 2 && !STOP_WORDS.has(term));
  const fromContext = contextTasks(state, context);
  let hits: TaskRecord[] = [];
  let used = terms.join(' ');
  if (terms.length > 0) {
    const attempts = [terms.join(' '), ...terms];
    for (const attempt of attempts) {
      const result = searchTasks(state, attempt).hits;
      if (result.length > 0) {
        hits = result.map((hit) => state.tasks[hit.task.id]).filter((task) => task !== undefined);
        used = attempt;
        break;
      }
    }
  }
  const cited = [...fromContext, ...hits.filter((task) => !fromContext.some((item) => item.id === task.id))].slice(0, 4);
  const citations = cited.map((task, index) => citationFor(state, task, index + 1));
  const markers = citations.map((item) => `[${String(item.n)}]`).join('');
  const toolCalls: AnswerPlan['toolCalls'] = [
    ...(context.length > 0 ? [{ id: 'q0', kind: 'read' as const, label: `Read ${plural(context.length, 'item', 'items')} from the context` }] : []),
    ...(terms.length > 0 ? [{ id: 'q1', kind: 'search' as const, label: `Searched "${used}" in tasks`, resultCount: hits.length }] : []),
  ];
  if (citations.length === 0) {
    return {
      toolCalls,
      markdown:
        terms.length === 0
          ? 'I can search your tasks, lists and docs and cite the source of each answer. Ask about a subject, a ref (such as TASK-104) or add items to the context with the + button.'
          : `I found nothing about **${used}** in the tasks. Try another word or add a list or a doc to the context with the + button.`,
      followUps: ["What's due this week?", 'Which tasks have no assignee?'],
    };
  }
  const first = cited[0];
  return {
    toolCalls,
    markdown: `${
      hits.length > 0
        ? `I found **${plural(hits.length, 'task', 'tasks')}** about “${used}” ${markers}.`
        : `I took into account what you added to the context ${markers}.`
    } ${first ? `The closest to what you asked is **${first.ref}**, “${first.title}”.` : ''}`,
    citations,
    tasks: cited.map((task) => taskItem(state, task)),
    followUps: ['Summarize these tasks', 'Which ones have no assignee?'],
  };
}

export function planAnswer(state: AppState, question: string, context: ChatContextItem[]): AnswerPlan {
  const text = normalize(question);
  if (/no assignee|no owner|unassigned/.test(text)) return unassigned(state, question);
  if (/due|deadline|overdue|urgent/.test(text)) return due(state);
  if (/hybrid|pgvector|embedding|vector search/.test(text)) return hybrid(state);
  if (/changed|yesterday|summar.*(week|day)|what's new/.test(text)) return changes(state);
  return search(state, question, context);
}
