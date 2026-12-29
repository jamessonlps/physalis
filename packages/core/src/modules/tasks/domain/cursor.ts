import { ActivityId, IsoDate, StatusId, TaskId } from '@physalis/contracts';
import { z } from 'zod';
import { hasNul } from '../../../shared/domain/text.ts';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

const withoutNul = (value: string): boolean => !hasNul(value);

const StatusKey = { g: z.int().min(0).max(2), sp: z.string().refine(withoutNul), si: StatusId };
const TaskKey = { tp: z.string().min(1).refine(withoutNul), id: TaskId };

export const ListCursorKey = z.discriminatedUnion('s', [
  z.strictObject({ s: z.literal('manual'), ...StatusKey, ...TaskKey }),
  z.strictObject({ s: z.literal('due'), ...StatusKey, dn: z.int().min(0).max(1), dv: IsoDate, ...TaskKey }),
  z.strictObject({ s: z.literal('priority'), ...StatusKey, pr: z.int().min(0).max(3), ...TaskKey }),
]);
export type ListCursorKey = z.infer<typeof ListCursorKey>;

export const ActivityCursorKey = z.strictObject({ c: Microseconds, id: ActivityId });
export type ActivityCursorKey = z.infer<typeof ActivityCursorKey>;

export const ArchivedCursorKey = z.strictObject({ c: Microseconds, id: TaskId });
export type ArchivedCursorKey = z.infer<typeof ArchivedCursorKey>;

export const FindTasksCursorKey = z.discriminatedUnion('s', [
  z.strictObject({ s: z.literal('due'), dn: z.int().min(0).max(1), dv: IsoDate, pr: z.int().min(0).max(3), id: TaskId }),
  z.strictObject({ s: z.literal('priority'), pr: z.int().min(0).max(3), dn: z.int().min(0).max(1), dv: IsoDate, id: TaskId }),
  z.strictObject({ s: z.literal('updated'), c: Microseconds, id: TaskId }),
  z.strictObject({ s: z.literal('created'), c: Microseconds, id: TaskId }),
]);
export type FindTasksCursorKey = z.infer<typeof FindTasksCursorKey>;
