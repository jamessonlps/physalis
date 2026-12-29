import {
  AI_CONTEXT_CHECKLIST_ITEM_CHARS,
  AI_CONTEXT_COMMENT_CHARS,
  AI_CONTEXT_DESCRIPTION_CHARS,
  AI_DESCRIPTION_MAX,
  AI_SUBTASKS_MAX,
  FILTER_JSON_MAX,
  FILTER_MAX_DEPTH,
  FILTER_NODES_MAX,
  AiListContext as AiListContextSchema,
  FilterGroup as FilterGroupSchema,
  TITLE_MAX_LENGTH,
  type AiListContext,
  type FilterDraftGroup,
  type FilterDraftNode,
  type FilterFieldId,
  type FilterOperator,
  type FilterValue,
} from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AiListContextInput, finishDescription, finishFilter, finishSubtasks, limitListContext, limitTaskContext, listBasis, taskBasis, type RawTaskContext } from './ai-actions.ts';
import { normalizeListFilter } from '../../../shared/domain/index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001001';
const STATUS_A = '019a0000-0000-7000-8000-000000001101';
const STATUS_B = '019a0000-0000-7000-8000-000000001102';
const ME = '019a0000-0000-7000-8000-000000002001';
const ANA = '019a0000-0000-7000-8000-000000002002';
const TAG = '019a0000-0000-7000-8000-000000005001';
const FIELD_DROP = '019a0000-0000-7000-8000-00000000f001';
const FIELD_TEXT = '019a0000-0000-7000-8000-00000000f002';
const FIELD_NUMBER = '019a0000-0000-7000-8000-00000000f003';
const FIELD_OFF = '019a0000-0000-7000-8000-00000000f0ff';
const OPTION_A = '019a0000-0000-7000-8000-00000000a001';
const OPTION_B = '019a0000-0000-7000-8000-00000000a002';
const FOREIGN = '019a0000-0000-7000-8000-00000000bbbb';

const rawTask = (over: Partial<RawTaskContext> = {}): RawTaskContext => ({
  spaceId: SPACE,
  localOnly: false,
  title: 'Fix the login',
  taskType: 'bug',
  description: '',
  parentTitle: null,
  subtasks: [],
  checklist: [],
  comments: [],
  counts: { subtasks: 0, checklist: 0, comments: 0 },
  ...over,
});

const LIST: AiListContext = AiListContextSchema.parse({
  spaceId: SPACE,
  localOnly: false,
  fields: [
    { id: FIELD_DROP, name: 'Client', type: 'dropdown', options: [{ id: OPTION_A, label: 'Acme' }, { id: OPTION_B, label: 'Globex' }] },
    { id: FIELD_TEXT, name: 'Note', type: 'text', options: [] },
    { id: FIELD_NUMBER, name: 'Points', type: 'number', options: [] },
  ],
  statuses: [
    { id: STATUS_A, name: 'To do', group: 'not_started' },
    { id: STATUS_B, name: 'Done', group: 'closed' },
  ],
  people: [
    { id: ME, name: 'John', kind: 'user', isSelf: true },
    { id: ANA, name: 'Ana', kind: 'user', isSelf: false },
  ],
  tags: [{ id: TAG, name: 'client' }],
});

let counter = 0;
const newId = (): string => {
  counter += 1;
  return `n${String(counter)}`;
};
const cond = (field: FilterFieldId, operator: FilterOperator, value: FilterValue = null): FilterDraftNode => ({ field, operator, value });
const group = (combinator: 'and' | 'or', ...children: FilterDraftNode[]): FilterDraftGroup => ({ combinator, children });
const finish = (draft: FilterDraftGroup | null) => finishFilter(draft, LIST, newId);

describe('[core:ai-app-rules] the context cut and the basis', () => {
  it('[core:ai-app-rules] the description is cut at the limits (without splitting a surrogate pair), and the subtasks and the checklist, at 50 items of 200 characters', () => {
    const limited = limitTaskContext(
      rawTask({
        description: 'a'.repeat(AI_CONTEXT_DESCRIPTION_CHARS + 500),
        subtasks: Array.from({ length: 60 }, (_, index) => `Subtask ${String(index)}`),
        checklist: Array.from({ length: 60 }, () => 'c'.repeat(AI_CONTEXT_CHECKLIST_ITEM_CHARS + 50)),
        counts: { subtasks: 60, checklist: 60, comments: 0 },
      }),
    );
    expect(limited.description).toHaveLength(AI_CONTEXT_DESCRIPTION_CHARS);
    expect(limited.subtasks).toHaveLength(50);
    expect(limited.subtasks[49]).toBe('Subtask 49');
    expect(limited.checklist).toHaveLength(50);
    expect(limited.checklist.every((item) => item.length === AI_CONTEXT_CHECKLIST_ITEM_CHARS)).toBe(true);
    expect(limited.counts).toEqual({ subtasks: 60, checklist: 60, comments: 0 });
    const emoji = limitTaskContext(rawTask({ description: `${'a'.repeat(AI_CONTEXT_DESCRIPTION_CHARS - 1)}😀 rest` }));
    expect(emoji.description).toBe('a'.repeat(AI_CONTEXT_DESCRIPTION_CHARS - 1));
    const whole = limitTaskContext(rawTask({ description: `${'a'.repeat(AI_CONTEXT_DESCRIPTION_CHARS - 2)}😀` }));
    expect(whole.description).toHaveLength(AI_CONTEXT_DESCRIPTION_CHARS);
    expect(limitTaskContext(rawTask({ description: 'short' })).description).toBe('short');
  });

  it('[core:ai-app-rules] the 10 most recent comments are kept, in the order they were written, each one cut at 500 characters', () => {
    const comments = Array.from({ length: 14 }, (_, index) => `${String(index)}:${'x'.repeat(AI_CONTEXT_COMMENT_CHARS + 10)}`);
    const limited = limitTaskContext(rawTask({ comments, counts: { subtasks: 0, checklist: 0, comments: 14 } }));
    expect(limited.comments).toHaveLength(10);
    expect(limited.comments.map((comment) => comment.split(':')[0])).toEqual(['4', '5', '6', '7', '8', '9', '10', '11', '12', '13']);
    expect(limited.comments.every((comment) => comment.length === AI_CONTEXT_COMMENT_CHARS)).toBe(true);
    expect(limited.counts.comments).toBe(14);
    expect(limitTaskContext(rawTask({ comments: ['one', 'two'] })).comments).toEqual(['one', 'two']);
  });

  it('[core:ai-app-rules] the list context is cut at 30 fields with 50 options, 50 statuses, 100 people and 100 tags', () => {
    const many = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));
    const huge: AiListContextInput = {
      ...LIST,
      fields: many(35, (index) => ({ id: FIELD_DROP, name: `Field ${String(index)}`, type: 'dropdown', options: many(60, () => ({ id: OPTION_A, label: 'x' })) })),
      statuses: many(55, () => ({ id: STATUS_A, name: 'x', group: 'active' })),
      people: many(120, () => ({ id: ME, name: 'x', kind: 'user', isSelf: false })),
      tags: many(130, () => ({ id: TAG, name: 'x' })),
    };
    expect(AiListContextSchema.safeParse(huge).success).toBe(false);
    const limited = limitListContext(huge);
    expect(AiListContextSchema.safeParse(limited).success).toBe(true);
    expect([limited.fields.length, limited.statuses.length, limited.people.length, limited.tags.length]).toEqual([30, 50, 100, 100]);
    expect(limited.fields.every((field) => field.options.length === 50)).toBe(true);
    expect(limitListContext(LIST)).toEqual(LIST);
  });

  it('[core:ai-app-rules] the basis counts only what went in: the title always, the parent, the description, subtasks, checklist and comments when there are any', () => {
    const empty = limitTaskContext(rawTask());
    expect(taskBasis(empty)).toEqual([{ kind: 'title', count: null }]);
    const full = limitTaskContext(
      rawTask({
        parentTitle: 'Launch',
        description: 'Text',
        subtasks: ['a', 'b', 'c'],
        checklist: ['x'],
        comments: Array.from({ length: 12 }, () => 'c'),
        counts: { subtasks: 3, checklist: 1, comments: 12 },
      }),
    );
    expect(taskBasis(full)).toEqual([
      { kind: 'title', count: null },
      { kind: 'parent', count: null },
      { kind: 'description', count: null },
      { kind: 'subtasks', count: 3 },
      { kind: 'checklist', count: 1 },
      { kind: 'comments', count: 10 },
    ]);
  });

  it('[core:ai-app-rules] the list basis always brings the fields, and the people and tags when there are any', () => {
    expect(listBasis(LIST)).toEqual([
      { kind: 'fields', count: 3 },
      { kind: 'people', count: 2 },
      { kind: 'tags', count: 1 },
    ]);
    expect(listBasis({ ...LIST, fields: [], people: [], tags: [] })).toEqual([{ kind: 'fields', count: 0 }]);
  });
});

describe('[core:ai-app-rules] the rules after the model: description and subtasks', () => {
  it('[core:ai-app-rules] the description comes out in NFC, trimmed and without NUL; empty, only spaces, or over 8000 is not valid', () => {
    expect(finishDescription('  Café of the day.  \n')).toBe('Café of the day.');
    expect(finishDescription('a\u0000b\u0000')).toBe('ab');
    expect(finishDescription('')).toBeNull();
    expect(finishDescription('  \n\t ')).toBeNull();
    expect(finishDescription('\u0000')).toBeNull();
    expect(finishDescription('a'.repeat(AI_DESCRIPTION_MAX))).toHaveLength(AI_DESCRIPTION_MAX);
    expect(finishDescription('a'.repeat(AI_DESCRIPTION_MAX + 1))).toBeNull();
    expect(finishDescription('e\u0301'.repeat(4001))).toHaveLength(4001);
  });

  it('[core:ai-app-rules] subtasks come out in NFC, trimmed, without NUL, without empty entries and without a title over the limit', () => {
    expect(finishSubtasks(['  Cafe\u0301  ', 'Com\u0000NUL', '', '   ', '\u0000', 'a'.repeat(TITLE_MAX_LENGTH + 1), 'a'.repeat(TITLE_MAX_LENGTH)], [])).toEqual(['Café', 'ComNUL', 'a'.repeat(TITLE_MAX_LENGTH)]);
  });

  it('[core:ai-app-rules] duplicates among themselves and those that already exist (ignoring case and accent form) are left out, and the first one counts', () => {
    expect(finishSubtasks(['Review text', 'REVIEW TEXT', 'review text', 'New résumé', 'Write test'], ['NEW RÉSUMÉ'])).toEqual(['Review text', 'Write test']);
    expect(finishSubtasks(['Re\u0301sume\u0301'], ['résumé'])).toEqual([]);
    expect(finishSubtasks([], ['x'])).toEqual([]);
  });

  it('[core:ai-app-rules] at most 8 subtasks, in the order of the model', () => {
    const titles = Array.from({ length: 12 }, (_, index) => `Step ${String(index)}`);
    const finished = finishSubtasks(titles, []);
    expect(finished).toHaveLength(AI_SUBTASKS_MAX);
    expect(finished).toEqual(titles.slice(0, AI_SUBTASKS_MAX));
    expect(finishSubtasks(['a', 'A', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], [])).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  });
});

describe('[core:ai-app-rules] the rules after the model: the filter', () => {
  it('[core:ai-app-rules] gives a new id to each node, and the result passes FilterGroup and normalizeListFilter without throwing', () => {
    const filter = finish(
      group('and', cond('priority', 'in', ['urgent']), group('or', cond('due', 'overdue'), cond('assignee', 'in', [ME])), cond('title', 'contains', '  login  ')),
    );
    expect(filter).not.toBeNull();
    if (filter === null) return;
    expect(FilterGroupSchema.parse(filter)).toEqual(filter);
    expect(normalizeListFilter(filter, { path: [], today: '2026-11-19', requireToday: true })).not.toBeNull();
    const ids: string[] = [];
    const collect = (node: typeof filter.children[number] | typeof filter): void => {
      ids.push(node.id);
      if (node.kind === 'group') node.children.forEach(collect);
    };
    collect(filter);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    expect(filter.children[2]).toMatchObject({ field: 'title', operator: 'contains', value: 'login' });
  });

  it('[core:ai-app-rules] drops the id that does not exist in the list (status, person, tag, option) and the one from another workspace, keeping the rest', () => {
    const filter = finish(
      group(
        'and',
        cond('status', 'in', [STATUS_A, FOREIGN]),
        cond('assignee', 'in', [FOREIGN]),
        cond('tag', 'not-in', [FOREIGN]),
        cond(`field:${FIELD_DROP}`, 'in', [FOREIGN]),
        cond('status', 'in', [STATUS_B]),
        cond(`field:${FIELD_DROP}`, 'in', [OPTION_A, OPTION_B]),
      ),
    );
    expect(filter?.children).toMatchObject([
      { field: 'status', value: [STATUS_B] },
      { field: `field:${FIELD_DROP}`, value: [OPTION_A, OPTION_B] },
    ]);
  });

  it('[core:ai-app-rules] the ids from the model in another case become the ids of the list, without repetition', () => {
    const filter = finish(group('and', cond('assignee', 'in', [ME.toUpperCase(), ME, ANA]), cond(`field:${FIELD_DROP.toUpperCase()}`, 'in', [OPTION_A.toUpperCase()])));
    expect(filter?.children).toMatchObject([
      { field: 'assignee', value: [ME, ANA] },
      { field: `field:${FIELD_DROP}`, value: [OPTION_A] },
    ]);
  });

  it('[core:ai-app-rules] drops the inactive or unknown field (a native field that does not exist, a custom field outside the list)', () => {
    const filter = finish(group('and', cond(`field:${FIELD_OFF}`, 'equals', 'x'), cond(z.custom<FilterFieldId>().parse('made-up'), 'in', ['x']), cond('field:not-a-uuid', 'in', ['x']), cond('priority', 'in', ['high'])));
    expect(filter?.children).toHaveLength(1);
    expect(filter?.children[0]).toMatchObject({ field: 'priority' });
  });

  it('[core:ai-app-rules] drops the operator from another family: native (priority with contains) and custom (dropdown with contains, number with on)', () => {
    const filter = finish(
      group(
        'and',
        cond('priority', 'contains', 'high'),
        cond('title', 'in', ['x']),
        cond('blocked', 'in', ['x']),
        cond(`field:${FIELD_DROP}`, 'contains', 'x'),
        cond(`field:${FIELD_NUMBER}`, 'on', '2026-11-19'),
        cond(`field:${FIELD_TEXT}`, 'yes'),
        cond(`field:${FIELD_NUMBER}`, 'gt', 3),
        cond(`field:${FIELD_TEXT}`, 'contains', 'note'),
        cond(`field:${FIELD_TEXT}`, 'not-empty'),
      ),
    );
    expect(filter?.children).toMatchObject([
      { field: `field:${FIELD_NUMBER}`, operator: 'gt', value: 3 },
      { field: `field:${FIELD_TEXT}`, operator: 'contains', value: 'note' },
      { field: `field:${FIELD_TEXT}`, operator: 'not-empty', value: null },
    ]);
  });

  it('[core:ai-app-rules] drops the value that does not follow the shape of the field (enum, date, number, blank text, empty list, value where it does not fit)', () => {
    const filter = finish(
      group(
        'and',
        cond('priority', 'in', ['extremely-urgent']),
        cond('due', 'on', '19/11/2026'),
        cond('estimate', 'gt', Number.NaN),
        cond('estimate', 'gt', 'a lot'),
        cond('title', 'contains', '   '),
        cond('tag', 'in', []),
        cond('status', 'in', STATUS_A),
        cond('blocked', 'yes', ['x']),
        cond('type', 'in', ['bug']),
        cond('due', 'before', '2026-12-01'),
        cond('estimate', 'lt', 60),
      ),
    );
    expect(filter?.children).toMatchObject([
      { field: 'type', value: ['bug'] },
      { field: 'due', operator: 'before', value: '2026-12-01' },
      { field: 'estimate', operator: 'lt', value: 60 },
    ]);
  });

  it('[core:ai-app-rules] a group left without a condition disappears, and with nothing left the result is null (also for a null draft)', () => {
    expect(finish(null)).toBeNull();
    expect(finish(group('and'))).toBeNull();
    expect(finish(group('and', cond('status', 'in', [FOREIGN])))).toBeNull();
    const filter = finish(group('and', group('or', cond('tag', 'in', [FOREIGN]), group('and')), cond('type', 'in', ['task'])));
    expect(filter?.children).toHaveLength(1);
    expect(filter?.children[0]).toMatchObject({ kind: 'condition', field: 'type' });
  });

  it('[core:ai-app-rules] respects the maximum depth: the group deeper than FILTER_MAX_DEPTH is dropped, the ones above stay', () => {
    let node: FilterDraftGroup = group('and', cond('priority', 'in', ['urgent']));
    for (let level = 0; level < FILTER_MAX_DEPTH + 1; level += 1) node = group(level % 2 === 0 ? 'or' : 'and', node, cond('type', 'in', ['bug']));
    const filter = finish(node);
    const depthOf = (current: FilterDraftGroup | NonNullable<typeof filter>): number =>
      current.children.reduce((max, child) => ('children' in child ? Math.max(max, depthOf(child) + 1) : max), 0);
    expect(filter).not.toBeNull();
    if (filter === null) return;
    expect(depthOf(filter)).toBeLessThanOrEqual(FILTER_MAX_DEPTH);
    expect(depthOf(filter)).toBe(FILTER_MAX_DEPTH);
    expect(normalizeListFilter(filter, { path: [], today: null, requireToday: false })).not.toBeNull();
  });

  it('[core:ai-app-rules] respects the maximum number of nodes: whatever goes past FILTER_NODES_MAX is dropped, in the order of the draft', () => {
    const conditions = Array.from({ length: FILTER_NODES_MAX + 10 }, (_, index) => cond('title', 'contains', `t${String(index)}`));
    const flat = finish(group('and', ...conditions));
    expect(flat?.children).toHaveLength(FILTER_NODES_MAX - 1);
    const nodes = (current: FilterDraftGroup | NonNullable<typeof flat>): number => 1 + current.children.reduce((sum, child) => sum + ('children' in child ? nodes(child) : 1), 0);
    if (flat !== null) expect(nodes(flat)).toBe(FILTER_NODES_MAX);
    const full = finish(group('and', ...conditions.slice(0, FILTER_NODES_MAX - 1), group('or', cond('type', 'in', ['bug']))));
    expect(full?.children).toHaveLength(FILTER_NODES_MAX - 1);
    expect(full?.children.every((child) => child.kind === 'condition')).toBe(true);
  });

  it('[core:ai-app-rules] a filter that goes past the JSON size of the list gives null, instead of a filter that does not fit in the URL', () => {
    const big = Array.from({ length: 29 }, (_, index) => cond('title', 'contains', `${String(index).padStart(2, '0')}${'x'.repeat(198)}`));
    expect(finish(group('and', ...big))).toBeNull();
    const fits = finish(group('and', ...big.slice(0, 5)));
    expect(JSON.stringify(fits).length).toBeLessThan(FILTER_JSON_MAX);
  });

  it('[core:ai-app-rules] an error that is not a validation error is not swallowed: it propagates as it is', () => {
    const value: string[] = ['urgent'];
    Object.defineProperty(value, 0, {
      get() {
        throw new Error('unexpected failure');
      },
    });
    expect(() => finish(group('and', cond('priority', 'in', value)))).toThrow('unexpected failure');
  });
});

describe('[core:locale-neutral-comparison] the title comparison without a fixed language', () => {
  it('[core:locale-neutral-comparison] accented capitals still match as they did in Portuguese', () => {
    const titles = ['ÉCLAIR', 'Naïve', 'ÉLAN', 'Rôle', 'CAFÉ', 'cafe'];
    expect(finishSubtasks(titles, ['éclair', 'NAÏVE'])).toEqual(['ÉLAN', 'Rôle', 'CAFÉ', 'cafe']);
    for (const title of titles) expect(title.toLowerCase()).toBe(title.toLocaleLowerCase('pt-BR'));
  });
});
