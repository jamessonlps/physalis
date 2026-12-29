import { ListId } from '@physalis/contracts';
import { z } from 'zod';
import { canonicalTaskLocator, parseOrFail, type TaskLocatorText } from '../../../shared/domain/index.ts';

export const SET_FAVORITE_OPERATION = 'set_favorite';
export const UNSET_FAVORITE_OPERATION = 'unset_favorite';

const FavoriteTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list'), id: ListId }),
  z.object({ kind: z.literal('task'), id: z.unknown() }),
]);

export type NormalizedFavoriteTarget = { readonly kind: 'list'; readonly id: ListId } | { readonly kind: 'task'; readonly id: TaskLocatorText };

export function normalizeFavoriteTarget(target: unknown): NormalizedFavoriteTarget {
  const parsed = parseOrFail(FavoriteTarget, target);
  return parsed.kind === 'list' ? { kind: 'list', id: parsed.id } : { kind: 'task', id: canonicalTaskLocator(parsed.id) };
}
