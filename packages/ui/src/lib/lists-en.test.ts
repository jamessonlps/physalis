import { forceLocale } from '@physalis/i18n/testing';
import { describe, expect, it } from 'vitest';

import type { CustomFieldDef, FilterCondition, FilterFieldId, FilterOperator, FilterValue, MutationPlan, PlanOperation } from './domain.ts';
import type { ListStatusItem } from './statuses.ts';

forceLocale('en');
const { describeCondition, describeFilter, newGroup, operatorLabel } = await import('./filter.ts');
const { changedSettings, copyName, dragRule, planSummary } = await import('./organize.ts');
const { describeReplacementMove, lastInGroupReason, previewReplacement, statusNameError, statusUsageLabel } = await import('./statuses.ts');

const fields: CustomFieldDef[] = [
  { id: 'area', name: 'Area', type: 'dropdown', options: [{ id: 'web', label: 'Web', color: 'blue' }], listIds: [] },
  { id: 'effort', name: 'Effort', type: 'number', options: [], listIds: [] },
  { id: 'owner', name: 'Client', type: 'text', options: [], listIds: [] },
];
const context = { statuses: [], assignees: [], tags: [{ id: 't1', name: 'backend', color: 'gray' as const }], fields };

function condition(field: FilterFieldId, operator: FilterOperator, value: FilterValue): FilterCondition {
  return { kind: 'condition', id: field, field, operator, value };
}

describe('[i18n:lists-en] filter phrases in English', () => {
  it.each([
    [condition('field:area', 'in', ['web', 'gone']), 'Area is Web or removed'],
    [condition('field:area', 'not-in', ['web']), 'Area is not Web'],
    [condition('tag', 'in', ['t1']), 'Tag includes backend'],
    [condition('tag', 'empty', null), 'Has no tags'],
    [condition('tag', 'not-empty', null), 'Has tags'],
    [condition('due', 'before', '2026-10-27'), 'Due date is before Oct 27, 2026'],
    [condition('due', 'overdue', null), 'Due date is overdue'],
    [condition('estimate', 'gt', 90), 'Estimate is greater than 1 h 30 min'],
    [condition('title', 'contains', 'login'), 'Title contains “login”'],
    [condition('blocked', 'yes', null), 'Is blocked'],
    [condition('blocked', 'no', null), "Isn't blocked"],
    [condition('field:area', 'in', ['web']), 'Area is Web'],
    [condition('field:effort', 'eq', 2.5), 'Effort equals 2.5'],
    [condition('field:owner', 'equals', 'Acme'), 'Client is exactly “Acme”'],
    [condition('field:owner', 'empty', null), 'Client is empty'],
    [condition('field:gone', 'in', ['x']), expect.stringContaining('Removed field')],
  ])('[i18n:lists-en] reads %o as a sentence', (input, sentence) => {
    expect(describeCondition(input, context)).toEqual(sentence);
  });

  it('[i18n:lists-en] joins the conditions with "and" and "or", with the inner group in parentheses', () => {
    const inner = newGroup('or', [condition('blocked', 'yes', null), condition('due', 'overdue', null)]);

    expect(describeFilter(newGroup('and', [condition('tag', 'empty', null), inner]), context)).toBe('Has no tags and (Is blocked or Due date is overdue)');
  });

  it('[i18n:lists-en] names the operators of tags apart from the others', () => {
    expect(operatorLabel('empty', 'tag')).toBe('has no tags');
    expect(operatorLabel('empty', 'title')).toBe('is empty');
  });
});

describe('[i18n:lists-en] view and status rules in English', () => {
  it('[i18n:lists-en] numbers the copies of a view and strips only the English suffix', () => {
    expect(copyName('Mine', [])).toBe('Mine (copy)');
    expect(copyName('Mine (copy)', ['Mine (copy)'])).toBe('Mine (copy 2)');
  });

  it('[i18n:lists-en] says what dragging does and what changed in a view', () => {
    expect(dragRule('status', 'board', fields)).toBe('Dragging a card changes the status.');
    expect(dragRule('field:area', 'board', fields)).toContain('the value of Area');
    const options = { groupBy: 'status' as const, sort: 'manual' as const, columns: [], cardFieldIds: [], priorities: [], types: [], tagIds: [], showClosed: true, query: '', filter: null };
    expect(changedSettings(options, { ...options, sort: 'due', showClosed: false })).toEqual(['Sorting', 'Closed tasks']);
  });

  it('[i18n:lists-en] counts operations and tasks of a plan', () => {
    const operation: PlanOperation = { id: 'o1', kind: 'update', ref: 'TASK-1', title: 'Login', expectedRevision: 1, changes: [], conflict: null };
    const plan: MutationPlan = {
      id: 'p1',
      title: 'Plan',
      kind: 'bulk-update',
      session: 's1',
      agent: { id: 'a1', name: 'Claude', kind: 'agent' },
      createdAt: '2026-10-27T12:00:00.000Z',
      expiresAt: '2026-10-28T12:00:00.000Z',
      state: 'pending',
      operations: [operation],
      hash: 'h',
      decidedBy: null,
      decidedAt: null,
      outcome: null,
    };

    expect(planSummary(plan)).toBe('1 operation in 1 task');
  });

  it('[i18n:lists-en] explains why a status name or a replacement is refused', () => {
    const todo: ListStatusItem = { id: 'a', name: 'To do', color: 'gray', group: 'not-started', taskCount: 0, archivedCount: 0 };
    const statuses: ListStatusItem[] = [todo, { id: 'b', name: 'Done', color: 'green', group: 'closed', taskCount: 2, archivedCount: 1 }];

    expect(statusNameError('', statuses)).toBe('Give the status a name.');
    expect(statusNameError('to do', statuses)).toBe('A status with this name already exists.');
    expect(lastInGroupReason(statuses, 'a')).toContain('This is the last status in ');
    expect(statuses.map(statusUsageLabel)).toEqual(['No tasks', '2 tasks and 1 archived']);
    expect(JSON.stringify(previewReplacement(statuses, []))).toContain('The set has no status in ');
    expect(describeReplacementMove({ from: { ...todo, taskCount: 1 }, to: { name: 'Backlog', color: 'gray', group: 'not-started' }, taskCount: 1, archivedCount: 0 })).toBe(
      '1 task from To do goes to Backlog',
    );
  });
});
