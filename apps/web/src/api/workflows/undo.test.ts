import { it, expect, describe } from 'vitest';
import { UndoAgentSessionPreview } from '@physalis/contracts';

import { isUndone } from './undo';

const SESSION = '00000000-0000-4000-8000-000000000301';

function task(n: number, effect: string, reason: string) {
  return {
    itemId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    effect,
    reason,
    detail: null,
  };
}

function preview(items: ReturnType<typeof task>[], alreadyUndone = 0, extra: { comments?: unknown[]; docs?: unknown[]; containers?: unknown[]; renames?: unknown[]; moves?: unknown[] } = {}) {
  return UndoAgentSessionPreview.parse({
    sessionId: SESSION,
    items,
    comments: extra.comments ?? [],
    docs: extra.docs ?? [],
    containers: extra.containers ?? [],
    renames: extra.renames ?? [],
    moves: extra.moves ?? [],
    alreadyUndone,
  });
}

const COMMENT = {
  commentId: '00000000-0000-4000-8000-000000000401',
  taskId: '00000000-0000-4000-8000-000000000001',
  taskRef: 'TASK-1',
  excerpt: 'I checked the script…',
  effect: 'delete',
  reason: 'comment_by_session',
};
const container = (kind: 'space' | 'folder' | 'list', n: number, effect: 'archive' | 'preserve') => ({
  kind,
  id: `00000000-0000-4000-8000-00000000050${String(n)}`,
  name: `Container ${String(n)}`,
  effect,
  reason: effect === 'archive' ? 'created_by_session' : 'container_not_empty',
});

describe('undo import', () => {

  it('the session only counts as undone when nothing else is archived or restored and something was already undone before', () => {
    expect(isUndone(preview([task(3, 'preserve', 'changed_after_session')], 2))).toBe(true);
    expect(isUndone(preview([], 2))).toBe(true);
    expect(isUndone(preview([], 0))).toBe(false);
    expect(isUndone(preview([task(1, 'archive', 'created_by_session')], 3))).toBe(false);
    expect(isUndone(preview([task(2, 'restore', 'changed_by_session')], 1))).toBe(false);
  });
});

describe('[web-api:undo-with-comments-and-containers] undo with comments and containers', () => {

  it('[web-api:undo-with-comments-and-containers] a session of only comments counts as undone after the undo, and not before', () => {
    expect(isUndone(preview([], 0, { comments: [COMMENT] }))).toBe(false);
    expect(isUndone(preview([], 1))).toBe(true);
    expect(isUndone(preview([], 3, { containers: [container('list', 4, 'preserve')] }))).toBe(true);
    expect(isUndone(preview([], 3, { containers: [container('list', 1, 'archive')] }))).toBe(false);
  });
});

const doc = (n: number, effect: 'archive' | 'preserve') => ({
  docId: `00000000-0000-4000-8000-00000000060${String(n)}`,
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  effect,
  reason: effect === 'archive' ? 'created_by_session' : 'doc_text_kept',
});

describe('[web-api:undo-with-docs] undo with docs', () => {

  it('[web-api:undo-with-docs] a session of only docs counts as undone after the undo (alreadyUndone), and not before', () => {
    expect(isUndone(preview([], 0, { docs: [doc(1, 'archive')] }))).toBe(false);
    expect(isUndone(preview([], 1, { docs: [doc(2, 'preserve')] }))).toBe(true);
    expect(isUndone(preview([], 1, { docs: [doc(1, 'archive')] }))).toBe(false);
  });
});
