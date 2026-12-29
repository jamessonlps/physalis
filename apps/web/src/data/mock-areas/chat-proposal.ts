import type { ChatContextItem, ChatTaskProposalItem } from '@physalis/ui';

const MAX_TASKS = 20;
const SAMPLE_TITLES = ['Task 1', 'Task 2', 'Task 3'];

export function proposalTitlesOf(question: string): string[] | null {
  const match = /create tasks/i.exec(question);
  if (match === null) return null;
  const rest = question.slice(match.index + match[0].length);
  const colon = rest.indexOf(':');
  if (colon === -1) return SAMPLE_TITLES;
  const titles = rest
    .slice(colon + 1)
    .split(';')
    .map((title) => title.trim())
    .filter((title) => title !== '')
    .slice(0, MAX_TASKS);
  return titles.length === 0 ? SAMPLE_TITLES : titles;
}

export function proposalOfTitles(proposalId: string, titles: readonly string[], context: readonly ChatContextItem[]): ChatTaskProposalItem {
  return {
    proposalId,
    listId: context.find((item) => item.kind === 'list')?.id ?? null,
    tasks: titles.map((title) => ({ title, description: null, dueDate: null, priority: null })),
    outcome: null,
  };
}

export function proposalMarkdown(count: number): string {
  return `I proposed ${String(count)} ${count === 1 ? 'task' : 'tasks'}. Check and accept ${count === 1 ? 'it' : 'them'} in the conversation.`;
}
