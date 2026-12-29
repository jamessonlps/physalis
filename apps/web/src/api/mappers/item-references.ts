import type { ItemReference } from '@physalis/contracts';
import type { ItemReferenceRow } from '@physalis/ui';

import { itemLocationOf, itemTitleOf, type PlaceContext } from './mention-candidates';
import { statusIn, toStatusGroup } from './hierarchy';

export function toReferenceRows(references: readonly ItemReference[], context: PlaceContext): ItemReferenceRow[] {
  return references.map((reference): ItemReferenceRow => {
    const { item } = reference;
    const base = {
      kind: item.kind,
      ref: item.ref,
      title: itemTitleOf(item),
      location: itemLocationOf(item, context),
      origins: [...reference.origins],
      linkId: reference.linkId,
    };
    return item.kind === 'task' ? { ...base, status: statusIn(context.index, item.listId, item.statusId, toStatusGroup(item.statusGroup)) } : base;
  });
}

export function docTitlesOf(references: readonly ItemReference[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const { item } of references) if (item.kind === 'doc' && item.title.trim() !== '') titles[item.ref] = item.title.trim();
  return titles;
}
