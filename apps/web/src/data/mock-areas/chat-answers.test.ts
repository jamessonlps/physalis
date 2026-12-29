import { beforeEach, describe, expect, it } from 'vitest';

import { planAnswer } from './chat-answers';
import { getState, resetState } from './engine/store';

describe('simulated chat answers', () => {
  beforeEach(() => {
    resetState();
  });

  it('lists the open tasks with no assignee from the cited list', () => {
    const plan = planAnswer(getState(), 'Which Backend tasks have no assignee?', []);
    expect(plan.tasks?.length).toBeGreaterThan(0);
    expect(plan.tasks?.every((item) => item.assigneeName === undefined && item.statusGroup !== 'closed')).toBe(true);
    expect(plan.toolCalls[0]?.label).toContain('no assignee');
  });

  it('cites sources in the question about hybrid search, with a code block and a claim without a source', () => {
    const plan = planAnswer(getState(), 'How will hybrid search work? Cite the sources.', []);
    expect(plan.citations?.map((item) => item.n)).toEqual([1, 2, 3]);
    expect(plan.markdown).toContain('```sql');
    expect(plan.unsupportedClaims).toBe(1);
  });

  it('searches the tasks, cites what it found and uses the context', () => {
    const plan = planAnswer(getState(), 'Tell me about the session quota', [
      { kind: 'task', id: 't-108', label: 'Expected revision in update_task', hint: 'TASK-108' },
    ]);
    expect(plan.citations?.[0]?.ref).toBe('TASK-108');
    expect(plan.toolCalls.some((call) => call.label.startsWith('Read 1 item'))).toBe(true);
    expect(plan.markdown).toMatch(/\[1\]/);
  });

  it('says it found nothing when the search finds nothing', () => {
    const plan = planAnswer(getState(), 'zzzxyz', []);
    expect(plan.citations).toBeUndefined();
    expect(plan.markdown).toContain('I found nothing');
  });
});
