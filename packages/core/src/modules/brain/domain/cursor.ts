import { SearchLayer, TaskId } from '@physalis/contracts';
import { z } from 'zod';

export const SearchCursorKey = z.strictObject({ x: z.boolean(), r: z.string().regex(/^\d+(\.\d+)?([eE][+-]?\d+)?$/), id: TaskId });
export type SearchCursorKey = z.infer<typeof SearchCursorKey>;

export const HybridSearchCursorKey = z.strictObject({
  x: z.boolean(),
  s: z.string().regex(/^\d+(\.\d+)?([eE][+-]?\d+)?$/),
  id: z.uuid(),
  l: z.array(SearchLayer).min(1).max(2),
});
export type HybridSearchCursorKey = z.infer<typeof HybridSearchCursorKey>;
