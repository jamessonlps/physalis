import { CommentId } from '@physalis/contracts';
import { z } from 'zod';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

export const CommentCursorKey = z.strictObject({ c: Microseconds, id: CommentId });
export type CommentCursorKey = z.infer<typeof CommentCursorKey>;
