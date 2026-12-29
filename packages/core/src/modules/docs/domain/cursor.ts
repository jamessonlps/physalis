import { DocId } from '@physalis/contracts';
import { z } from 'zod';
import { Microseconds } from '../../../shared/domain/cursor-microseconds.ts';

export const DocCursorKey = z.strictObject({ c: Microseconds, id: DocId });
export type DocCursorKey = z.infer<typeof DocCursorKey>;

export const DocManualCursorKey = z.strictObject({ p: z.string().min(1), id: DocId });
export type DocManualCursorKey = z.infer<typeof DocManualCursorKey>;

export const ArchivedDocCursorKey = z.strictObject({ c: Microseconds, id: DocId });
export type ArchivedDocCursorKey = z.infer<typeof ArchivedDocCursorKey>;
