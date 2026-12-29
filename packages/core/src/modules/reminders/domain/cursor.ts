import { NotificationId } from '@physalis/contracts';
import { z } from 'zod';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

export const NotificationCursorKey = z.strictObject({ t: Microseconds, id: NotificationId });
export type NotificationCursorKey = z.infer<typeof NotificationCursorKey>;
