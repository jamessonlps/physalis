import {
  newCondition,
  newGroup,
  type Actor,
  type CustomFieldDef,
  type FilterCondition,
  type FilterGroup,
  type FilterNode,
  type Tag,
  type TaskType,
} from '@physalis/ui';

export interface DescriptionInput {
  title: string;
  type: TaskType;
  subtasks: string[];
  checklistItems: string[];
  commentCount: number;
  parentTitle: string | null;
}

export interface Generated<T> {
  result: T;
  basis: string[];
}

const STEPS: Record<TaskType, string[]> = {
  bug: ['Reproduce the problem with a minimal case.', 'Fix the cause, not only the symptom.', 'Cover it with a test that failed before.'],
  improvement: ["Describe today's behavior and the desired one.", 'Make the change without breaking what already works.', 'Update the documentation that mentioned the old behavior.'],
  research: ['List the questions that need an answer.', 'Compare the options with a measured criterion.', 'Record the decision and the reason.'],
  milestone: ['List what needs to be ready.', 'Mark who is responsible for each part.', 'Confirm the completion criterion.'],
  task: ['Understand the request and what changes for those who use it.', 'Make the change in small steps.', 'Check the result and tell whoever was waiting for it.'],
};

const DONE: Record<TaskType, string> = {
  bug: 'the problem no longer happens and there is one more test that covers it.',
  improvement: 'the new behavior is live and the documentation matches it.',
  research: 'the decision is written down, with the reason and the discarded options.',
  milestone: 'all items are completed and the criterion was checked.',
  task: 'the result was checked and nobody is waiting for this task any more.',
};

function sentence(text: string): string {
  const trimmed = text.trim().replace(/[.:;]+$/, '');
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

export function draftDescription(input: DescriptionInput): Generated<string> {
  const steps = input.subtasks.length > 0 ? input.subtasks.map((item) => `${sentence(item)}.`) : input.checklistItems.length > 0 ? input.checklistItems.map((item) => `${sentence(item)}.`) : STEPS[input.type];
  const context = input.parentTitle ? ` Part of “${input.parentTitle}”.` : '';
  const markdown = [
    `${sentence(input.title)}.${context}`,
    '',
    '**What to do**',
    '',
    ...steps.map((step) => `- ${step}`),
    '',
    `**Done when** ${DONE[input.type]}`,
  ].join('\n');
  const basis = ['the title'];
  if (input.parentTitle) basis.push('the parent task');
  if (input.subtasks.length > 0) basis.push(`${String(input.subtasks.length)} ${input.subtasks.length === 1 ? 'subtask' : 'subtasks'}`);
  if (input.checklistItems.length > 0) basis.push('o checklist');
  if (input.commentCount > 0) basis.push(`${String(input.commentCount)} ${input.commentCount === 1 ? 'comment' : 'comments'}`);
  return { result: markdown, basis };
}

export function suggestSubtasks(input: { title: string; type: TaskType; existing: string[] }): Generated<string[]> {
  const subject = input.title.replace(/[.:;]+$/, '');
  const proposals: Record<TaskType, string[]> = {
    bug: [`Reproduce: ${subject}`, 'Find the cause', 'Fix it and cover it with a test', 'Check in another sample list'],
    improvement: [`Describe the desired behavior: ${subject}`, 'Implement the change', 'Update the documentation', 'Check both themes'],
    research: [`List the questions: ${subject}`, 'Compare the options', 'Write the decision'],
    milestone: ['List the missing items', 'Mark who is responsible for each one', 'Check the completion criterion'],
    task: [`Understand the request: ${subject}`, 'Make the change', 'Check the result'],
  };
  const taken = new Set(input.existing.map((title) => title.toLocaleLowerCase('en')));
  const fresh = proposals[input.type].filter((title) => !taken.has(title.toLocaleLowerCase('en')));
  return { result: fresh, basis: input.existing.length > 0 ? ['the title', 'the existing subtasks'] : ['the title'] };
}

function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export interface FilterPhraseContext {
  today: string;
  fields: readonly CustomFieldDef[];
  assignees: readonly Actor[];
  tags: readonly Tag[];
}

function has(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

export function filterFromPhrase(phrase: string, context: FilterPhraseContext): Generated<FilterGroup> | null {
  const text = normalize(phrase);
  const withField = (field: FilterCondition['field'], patch: Partial<FilterCondition>): FilterCondition => ({
    ...newCondition(field, context.fields),
    ...patch,
  });

  const urgency: FilterNode[] = [];
  const priorities: string[] = [];
  if (has(text, /\burgent/)) priorities.push('urgent');
  if (has(text, /\bhigh\b|\bhigh priority/)) priorities.push('high');
  if (has(text, /\bno priority\b/)) priorities.push('none');
  if (priorities.length > 0) urgency.push(withField('priority', { operator: 'in', value: priorities }));
  if (has(text, /overdue/)) urgency.push(withField('due', { operator: 'overdue', value: null }));
  if (has(text, /\bfor today\b|\bdue today\b|\bexpiring today\b/)) urgency.push(withField('due', { operator: 'on', value: context.today }));

  const rest: FilterNode[] = [];
  const types: string[] = [];
  if (has(text, /\bbugs?\b/)) types.push('bug');
  if (has(text, /\bimprovements?\b/)) types.push('improvement');
  if (has(text, /\bresearch\b/)) types.push('research');
  if (has(text, /\bmilestones?\b/)) types.push('milestone');
  if (types.length > 0) rest.push(withField('type', { operator: 'in', value: types }));

  if (has(text, /no assignee|nobody|no owner|unassigned/)) {
    rest.push(withField('assignee', { operator: 'empty', value: null }));
  } else {
    const people = context.assignees
      .filter((actor) => (actor.isCurrentUser === true ? has(text, /\bmy\b|\bmine\b/) : has(text, new RegExp(`\\b${normalize(actor.name.split(' ')[0] ?? actor.name)}\\b`))))
      .map((actor) => actor.id);
    if (has(text, /\bfrom agents\b|\bof agents\b|\bof the agent\b/)) {
      people.push(...context.assignees.filter((actor) => actor.kind === 'agent').map((actor) => actor.id));
    }
    if (people.length > 0) rest.push(withField('assignee', { operator: 'in', value: [...new Set(people)] }));
  }

  if (has(text, /unblocked|not blocked|free/)) rest.push(withField('blocked', { operator: 'no', value: null }));
  else if (has(text, /\bblocked\b/)) rest.push(withField('blocked', { operator: 'yes', value: null }));

  if (has(text, /\bcompleted\b|\bdone\b|\bclosed\b|\bfinished\b/)) rest.push(withField('status-group', { operator: 'in', value: ['closed'] }));
  else if (has(text, /in progress/)) rest.push(withField('status-group', { operator: 'in', value: ['active'] }));
  else if (has(text, /\bopen(ed)?\b|still open|\bpending\b/)) rest.push(withField('status-group', { operator: 'not-in', value: ['closed'] }));

  const tagIds = context.tags.filter((tag) => has(text, new RegExp(`\\b${normalize(tag.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`))).map((tag) => tag.id);
  if (tagIds.length > 0) rest.push(withField('tag', { operator: 'in', value: tagIds }));

  const quoted = /["“]([^"”]+)["”]/.exec(phrase);
  if (quoted?.[1]) rest.push(withField('title', { operator: 'contains', value: quoted[1] }));

  const urgencyNodes: FilterNode[] =
    urgency.length > 1 && has(text, /\bor\b/) ? [newGroup('or', urgency)] : urgency;
  const children = [...urgencyNodes, ...rest];
  if (children.length === 0) return null;
  return { result: newGroup('and', children), basis: ["this list's fields", 'the people and agents'] };
}
