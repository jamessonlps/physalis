import { ListArchivedDocsOutput } from '@physalis/contracts';
import type { ArchivedDocItem } from '@physalis/ui';

import type { DocContext } from './docs';
import { pathOfNode } from './hierarchy';

export function toArchivedDocPages(pages: readonly ListArchivedDocsOutput[], context: DocContext): { items: ArchivedDocItem[]; total: number } {
  const seen = new Set<string>();
  const unique: ListArchivedDocsOutput['items'] = [];
  for (const item of pages.flatMap((page) => page.items)) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  return { items: toArchivedDocItems({ items: unique, nextCursor: null, total: 0 }, context), total: pages.at(-1)?.total ?? 0 };
}

export function toArchivedDocItems(output: ListArchivedDocsOutput, context: DocContext): ArchivedDocItem[] {
  return output.items.map((item) => ({
    id: item.ref,
    title: item.title,
    location: pathOfNode(context.hierarchy, item.location.kind, item.location.id) ?? [],
    archivedAt: item.archivedAt,
    archivedBy: context.actors.get(item.archivedByActorId),
  }));
}
