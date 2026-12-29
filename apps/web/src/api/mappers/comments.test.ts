import { it, expect, describe } from 'vitest';
import { Comment as ApiComment } from '@physalis/contracts';

import { toComment } from './comments';

const TASK = '00000000-0000-4000-8000-000000000101';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const SESSION = '00000000-0000-4000-8000-0000000000e1';
const C1 = '00000000-0000-4000-8000-000000000b01';
const C2 = '00000000-0000-4000-8000-000000000b02';

function apiComment(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    taskId: TASK,
    author: { id: ME, kind: 'user', name: 'John Doe' },
    session: null,
    bodyMd: `Text ${id.slice(-2)}`,
    createdAt: '2026-11-08T15:00:00.000Z',
    editedAt: null,
    ...overrides,
  };
}

describe('[web-api:comments] comments client', () => {

  it('[web-api:comments] adapts the author (your own gets "You"; the agent stays as agent) and the session by name', () => {
    const mine = toComment(ApiComment.parse(apiComment(C1)), ME);
    const agent = toComment(
      ApiComment.parse(
        apiComment(C2, {
          session: { id: SESSION, name: 'Review session' },
          editedAt: '2026-11-08T16:00:00.000Z',
          author: { id: CODEX, kind: 'agent', name: 'Codex' },
        }),
      ),
      ME,
    );

    expect(mine).toEqual({
      id: C1,
      author: { id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true },
      at: '2026-11-08T15:00:00.000Z',
      bodyMd: 'Text 01',
      editedAt: null,
      session: null,
    });
    expect(agent.author).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(agent).toMatchObject({ session: 'Review session', editedAt: '2026-11-08T16:00:00.000Z' });
  });
});
