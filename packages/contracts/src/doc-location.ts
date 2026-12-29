import './zod-runtime.ts';
import { z } from 'zod';
import { FolderId, ListId, SpaceId } from './ids.ts';

export const DocLocation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('space'), id: SpaceId }),
  z.object({ kind: z.literal('folder'), id: FolderId }),
  z.object({ kind: z.literal('list'), id: ListId }),
]);
export type DocLocation = z.infer<typeof DocLocation>;
