import { describe, expect, it } from 'vitest';

import { countConditions, describeFilter, type Actor, type Tag } from '@physalis/ui';

import { draftDescription, filterFromPhrase, suggestSubtasks } from './ai-actions-sim';

const you: Actor = { id: 'me', name: 'John Doe', kind: 'human', isCurrentUser: true };
const claude: Actor = { id: 'claude', name: 'Claude Code', kind: 'agent' };
const backend: Tag = { id: 'tag-backend', name: 'backend', color: 'blue' };
const context = { today: '2026-10-27', fields: [], assignees: [you, claude], tags: [backend] };
const describe2 = (phrase: string) => {
  const generated = filterFromPhrase(phrase, context);
  return generated ? describeFilter(generated.result, { statuses: [], assignees: [you, claude], tags: [backend], fields: [] }) : null;
};

describe('filterFromPhrase', () => {
  it('joins urgent and overdue by OR and the assignee by AND', () => {
    expect(describe2('urgent or overdue tasks that nobody picked up')).toBe(
      '(Priority is Urgent or Due date is overdue) and Assignee is empty',
    );
  });

  it('understands type, blocking, tag and assignee by name', () => {
    expect(describe2('blocked Claude bugs with backend')).toBe(
      'Type is Bug and Assignee is Claude Code and Is blocked and Tag includes backend',
    );
  });

  it('understands mine and open', () => {
    expect(describe2('my open tasks')).toBe('Assignee is You and Status group is not Closed');
  });

  it('returns null when it recognizes nothing', () => {
    expect(filterFromPhrase('anything', context)).toBeNull();
  });

  it('only generates complete conditions', () => {
    const generated = filterFromPhrase('urgent overdue', context);
    expect(generated && countConditions(generated.result)).toBe(2);
  });
});

describe('draftDescription', () => {
  it('uses the subtasks as steps and says where it read them from', () => {
    const generated = draftDescription({
      title: 'revision conflict in update_task',
      type: 'bug',
      subtasks: ['Diverging revision test', 'Conflict message'],
      checklistItems: [],
      commentCount: 2,
      parentTitle: null,
    });
    expect(generated.result).toContain('- Diverging revision test.');
    expect(generated.result).toContain('**Done when**');
    expect(generated.basis).toEqual(['the title', '2 subtasks', '2 comments']);
  });
});

describe('suggestSubtasks', () => {
  it('does not repeat subtasks that already exist', () => {
    const first = suggestSubtasks({ title: 'Dashboard', type: 'milestone', existing: [] });
    const second = suggestSubtasks({ title: 'Dashboard', type: 'milestone', existing: [first.result[0] ?? ''] });
    expect(second.result).toHaveLength(first.result.length - 1);
  });
});
