import { describe, expect, it } from 'vitest';
import {
  COMMENT_OPERATIONS,
  Comment,
  CommentBody,
  CommentId,
  CreateCommentInput,
  DeleteCommentResponse,
  DESCRIPTION_MAX_LENGTH,
  DOMAIN_RESOURCES,
  ListCommentsInput,
  ListCommentsOutput,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  UpdateCommentInput,
} from './index.ts';

const COMMENT = '019a0000-0000-7000-8000-000000006001';
const TASK = '019a0000-0000-7000-8000-000000002001';
const ACTOR = '019a0000-0000-7000-8000-000000001002';
const AGENT = '019a0000-0000-7000-8000-000000001003';
const SESSION = '019a0000-0000-7000-8000-000000003001';

const BASE = {
  id: COMMENT,
  taskId: TASK,
  author: { id: ACTOR, kind: 'user', name: 'Dev' },
  session: null,
  bodyMd: 'Text **in** Markdown',
  createdAt: '2026-11-06T12:00:00.000Z',
  editedAt: null,
};

describe('comment contracts', () => {
  it('[contracts:comments] empty text, only spaces and text above the limit are refused, in bodyMd', () => {
    for (const schema of [CreateCommentInput, UpdateCommentInput]) {
      expect(schema.safeParse({ bodyMd: '' }).success).toBe(false);
      expect(schema.safeParse({ bodyMd: ' \n\t ' }).success).toBe(false);
      expect(schema.safeParse({ bodyMd: 'a'.repeat(DESCRIPTION_MAX_LENGTH + 1) }).success).toBe(false);
      expect(schema.safeParse({ bodyMd: 'a'.repeat(DESCRIPTION_MAX_LENGTH) }).success).toBe(true);
      expect(schema.safeParse({}).success).toBe(false);
      const result = schema.safeParse({ bodyMd: '   ' });
      expect(result.success ? [] : result.error.issues.map((issue) => issue.path)).toEqual([['bodyMd']]);
      expect(result.success ? [] : result.error.issues.map((issue) => issue.message)).toEqual(['Comment cannot be only whitespace.']);
    }
    expect(CommentBody.parse('  oi  ')).toBe('  oi  ');
  });

  it('[contracts:comments] the comment accepts a person author and an agent author with a session', () => {
    expect(Comment.parse(BASE)).toEqual(BASE);
    const byAgent = {
      ...BASE,
      author: { id: AGENT, kind: 'agent', name: 'Claude' },
      session: { id: SESSION, name: 'Review session' },
      editedAt: '2026-11-06T12:05:00.000Z',
    };
    expect(Comment.parse(byAgent)).toEqual(byAgent);
    expect(Comment.safeParse({ ...BASE, author: { ...BASE.author, kind: 'robot' } }).success).toBe(false);
    expect(Comment.safeParse({ ...BASE, id: 'x' }).success).toBe(false);
    expect(CommentId.safeParse(COMMENT).success).toBe(true);
    expect(DeleteCommentResponse.parse({ id: COMMENT, extra: 1 })).toEqual({ id: COMMENT });
  });

  it('[contracts:comments] the page defaults to 50 with a cap of 100, and the list carries the next cursor', () => {
    expect(ListCommentsInput.parse({}).limit).toBe(PAGE_LIMIT_DEFAULT);
    expect(ListCommentsInput.parse({ limit: PAGE_LIMIT_MAX }).limit).toBe(PAGE_LIMIT_MAX);
    expect(ListCommentsInput.safeParse({ limit: PAGE_LIMIT_MAX + 1 }).success).toBe(false);
    expect(ListCommentsInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListCommentsInput.safeParse({ cursor: '' }).success).toBe(false);
    expect(ListCommentsOutput.parse({ items: [BASE], nextCursor: null }).items).toHaveLength(1);
    expect(ListCommentsOutput.safeParse({ items: [] }).success).toBe(false);
  });

  it('[contracts:comments] the three operations and the comment resource exist', () => {
    expect(COMMENT_OPERATIONS).toEqual(['add_comment', 'edit_comment', 'delete_comment']);
    expect(DOMAIN_RESOURCES).toContain('comment');
  });
});
