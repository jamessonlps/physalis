import { z } from 'zod';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

export const GoldenCursorKey = z.strictObject({ c: Microseconds, id: z.uuid() });
export type GoldenCursorKey = z.infer<typeof GoldenCursorKey>;

export const ChatConversationCursorKey = z.strictObject({ t: Microseconds, id: z.uuid() });
export type ChatConversationCursorKey = z.infer<typeof ChatConversationCursorKey>;

export const ChatMessageCursorKey = z.strictObject({ s: z.int().min(1) });
export type ChatMessageCursorKey = z.infer<typeof ChatMessageCursorKey>;
