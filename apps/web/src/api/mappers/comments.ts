import type { Comment as ApiComment } from '@physalis/contracts';
import type { Comment, RefOption } from '@physalis/ui';

import { toActor } from './actors';

export function toComment(comment: ApiComment, selfActorId: string | null): Comment {
  return {
    id: comment.id,
    author: toActor(comment.author, selfActorId),
    at: comment.createdAt,
    bodyMd: comment.bodyMd,
    editedAt: comment.editedAt,
    session: comment.session?.name ?? null,
  };
}

export function toRefOption(task: { ref: string; title: string }): RefOption {
  return { ref: task.ref, title: task.title };
}
