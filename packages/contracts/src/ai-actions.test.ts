import { describe, expect, it } from 'vitest';
import {
  AI_DESCRIPTION_MAX,
  AI_FAILURES,
  AI_SUBTASKS_MAX,
  AiDescriptionPreview,
  AiFilterInput,
  AiFilterPreview,
  AiListContext,
  AiSubtasksPreview,
  AiTaskContext,
  AiTaskInput,
  ERROR_CODES,
  ErrorResponse,
  FILTER_MAX_DEPTH,
  FilterDraft,
  filterDraftDepth,
  TITLE_MAX_LENGTH,
  type FilterDraftGroup,
} from './index.ts';

const SPACE = '019a0000-0000-7000-8000-000000001001';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const STATUS = '019a0000-0000-7000-8000-000000001101';
const FIELD = '019a0000-0000-7000-8000-000000004001';
const OPTION = '019a0000-0000-7000-8000-000000004002';
const TAG = '019a0000-0000-7000-8000-000000005001';
const TRACE = 'a'.repeat(32);

const BASIS = [
  { kind: 'title', count: null },
  { kind: 'subtasks', count: 3 },
] as const;

function nested(levels: number): FilterDraftGroup {
  let group: FilterDraftGroup = { combinator: 'and', children: [{ field: 'blocked', operator: 'yes', value: null }] };
  for (let level = 0; level < levels; level += 1) group = { combinator: 'or', children: [group] };
  return group;
}

describe('[contracts:ai-app] the AI contract in the app', () => {
  it('[contracts:ai-app] the inputs accept the right format: empty body on the tasks and a trimmed phrase with "today" in the filter', () => {
    expect(AiTaskInput.parse({})).toEqual({});
    expect(AiTaskInput.safeParse({ extra: 1 }).success).toBe(false);
    expect(AiFilterInput.parse({ phrase: '  urgent with no assignee  ', today: '2026-11-19' })).toEqual({ phrase: 'urgent with no assignee', today: '2026-11-19' });
    expect(AiFilterInput.parse({ phrase: 'a'.repeat(300), today: '2026-11-19' }).phrase).toHaveLength(300);
  });

  it('[contracts:ai-app] the inputs refuse a blank phrase, one above 300, "today" that is not a date, and an extra field', () => {
    expect(AiFilterInput.safeParse({ phrase: '   ', today: '2026-11-19' }).success).toBe(false);
    expect(AiFilterInput.safeParse({ phrase: 'a'.repeat(301), today: '2026-11-19' }).success).toBe(false);
    expect(AiFilterInput.safeParse({ phrase: 'bugs' }).success).toBe(false);
    expect(AiFilterInput.safeParse({ phrase: 'bugs', today: '19/11/2026' }).success).toBe(false);
    expect(AiFilterInput.safeParse({ phrase: 'bugs', today: '2026-11-19', model: 'x' }).success).toBe(false);
  });

  it('[contracts:ai-app] the description preview refuses empty Markdown or Markdown above the limit, and an extra field', () => {
    const base = { markdown: 'Text.', basis: BASIS, provider: 'fake', model: 'fake-chat' };
    expect(AiDescriptionPreview.parse(base)).toEqual(base);
    expect(AiDescriptionPreview.safeParse({ ...base, markdown: '' }).success).toBe(false);
    expect(AiDescriptionPreview.safeParse({ ...base, markdown: 'a'.repeat(AI_DESCRIPTION_MAX) }).success).toBe(true);
    expect(AiDescriptionPreview.safeParse({ ...base, markdown: 'a'.repeat(AI_DESCRIPTION_MAX + 1) }).success).toBe(false);
    expect(AiDescriptionPreview.safeParse({ ...base, apiKey: 'x' }).success).toBe(false);
    expect(AiDescriptionPreview.safeParse({ ...base, provider: 'made-up' }).success).toBe(false);
  });

  it('[contracts:ai-app] the subtasks preview accepts empty (nothing new) and refuses more than 8 titles or a long title', () => {
    const base = { basis: BASIS, provider: 'fake_local', model: 'fake-local-chat' };
    expect(AiSubtasksPreview.parse({ ...base, titles: [] }).titles).toEqual([]);
    expect(AiSubtasksPreview.safeParse({ ...base, titles: Array.from({ length: AI_SUBTASKS_MAX }, (_, i) => `Step ${String(i)}`) }).success).toBe(true);
    expect(AiSubtasksPreview.safeParse({ ...base, titles: Array.from({ length: AI_SUBTASKS_MAX + 1 }, (_, i) => `Step ${String(i)}`) }).success).toBe(false);
    expect(AiSubtasksPreview.safeParse({ ...base, titles: ['a'.repeat(TITLE_MAX_LENGTH + 1)] }).success).toBe(false);
    expect(AiSubtasksPreview.safeParse({ ...base, titles: [''] }).success).toBe(false);
  });

  it('[contracts:ai-app] the filter preview accepts null ("did not understand") or a complete FilterGroup, and refuses a filter without ids', () => {
    const base = { basis: BASIS, provider: 'fake', model: 'fake-chat' };
    expect(AiFilterPreview.parse({ ...base, filter: null }).filter).toBeNull();
    const filter = { kind: 'group', id: 'root', combinator: 'and', children: [{ kind: 'condition', id: 'a', field: 'blocked', operator: 'yes', value: null }] };
    expect(AiFilterPreview.parse({ ...base, filter }).filter).toEqual(filter);
    expect(AiFilterPreview.safeParse({ ...base, filter: { combinator: 'and', children: [] } }).success).toBe(false);
  });

  it('[contracts:ai-app] the FilterDraft is the group without ids, nested up to the filter depth, and refuses what goes beyond it', () => {
    const draft: FilterDraftGroup = {
      combinator: 'and',
      children: [
        { field: 'priority', operator: 'in', value: ['urgent'] },
        { combinator: 'or', children: [{ field: 'due', operator: 'overdue', value: null }, { field: `field:${FIELD}`, operator: 'gt', value: 3 }] },
      ],
    };
    expect(FilterDraft.parse(draft)).toEqual(draft);
    expect(FilterDraft.safeParse(nested(FILTER_MAX_DEPTH - 1)).success).toBe(true);
    expect(filterDraftDepth(nested(FILTER_MAX_DEPTH))).toBe(FILTER_MAX_DEPTH);
    expect(FilterDraft.safeParse(nested(FILTER_MAX_DEPTH)).success).toBe(true);
    expect(FilterDraft.safeParse(nested(FILTER_MAX_DEPTH + 1)).success).toBe(false);
    expect(FilterDraft.safeParse({ combinator: 'and', children: [{ kind: 'condition', field: 'priority', operator: 'in', value: ['urgent'] }] }).success).toBe(false);
    expect(FilterDraft.safeParse({ combinator: 'and', children: [{ field: 'priority', operator: 'almost', value: null }] }).success).toBe(false);
    expect(FilterDraft.safeParse({ combinator: 'e', children: [] }).success).toBe(false);
    expect(FilterDraft.safeParse({ combinator: 'and', children: [], id: 'root' }).success).toBe(false);
  });

  it('[contracts:ai-app] the contexts have the core format: the task with the totals and the list with fields, statuses, people and tags', () => {
    const task = {
      spaceId: SPACE,
      localOnly: false,
      title: 'Fix the login',
      taskType: 'bug',
      description: 'Text',
      parentTitle: null,
      subtasks: ['Reproduce'],
      checklist: ['Item'],
      comments: ['Comment'],
      counts: { subtasks: 1, checklist: 1, comments: 14 },
    };
    expect(AiTaskContext.parse(task)).toEqual(task);
    expect(AiTaskContext.safeParse({ ...task, comments: Array.from({ length: 11 }, () => 'c') }).success).toBe(false);
    expect(AiTaskContext.safeParse({ ...task, description: 'a'.repeat(4001) }).success).toBe(false);
    expect(AiTaskContext.safeParse({ ...task, extra: 1 }).success).toBe(false);
    const list = {
      spaceId: SPACE,
      localOnly: true,
      fields: [{ id: FIELD, name: 'Client', type: 'dropdown', options: [{ id: OPTION, label: 'Acme' }] }],
      statuses: [{ id: STATUS, name: 'To do', group: 'not_started' }],
      people: [{ id: ACTOR, name: 'Ana', kind: 'user', isSelf: true }],
      tags: [{ id: TAG, name: 'client' }],
    };
    expect(AiListContext.parse(list)).toEqual(list);
    expect(AiListContext.safeParse({ ...list, tags: Array.from({ length: 101 }, () => ({ id: TAG, name: 't' })) }).success).toBe(false);
    expect(AiListContext.safeParse({ ...list, fields: Array.from({ length: 31 }, () => list.fields[0]) }).success).toBe(false);
  });

  it('[contracts:ai-app] ai_failed and aiFailure enter the ErrorResponse, and aiFailure only accepts the seven causes', () => {
    expect(ERROR_CODES).toContain('ai_failed');
    expect(AI_FAILURES).toEqual(['provider_auth', 'provider_rate_limit', 'provider_unavailable', 'timeout', 'provider_error', 'not_configured', 'invalid_output']);
    for (const aiFailure of AI_FAILURES) {
      expect(ErrorResponse.safeParse({ error: { code: 'ai_failed', message: 'x', traceId: TRACE, details: { aiFailure } } }).success).toBe(true);
    }
    expect(ErrorResponse.safeParse({ error: { code: 'ai_failed', message: 'x', traceId: TRACE, details: { aiFailure: 'aborted' } } }).success).toBe(false);
  });
});
