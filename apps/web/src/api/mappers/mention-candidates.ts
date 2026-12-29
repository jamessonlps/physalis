import type { HierarchyOutput, ReferencedItem } from '@physalis/contracts';
import type { ItemLinkTarget, MentionOption } from '@physalis/ui';

import { pathText } from '../presenters/paths';
import { UNTITLED_DOC } from '../realtime/collab-mention';
import { pathOfNode, statusIn, toStatusGroup, type HierarchyIndex } from './hierarchy';

export interface PlaceContext {
  hierarchy: HierarchyOutput;
  index: HierarchyIndex;
}

export function itemTitleOf(item: ReferencedItem): string {
  return item.kind === 'doc' && item.title.trim() === '' ? UNTITLED_DOC : item.title;
}

export function itemLocationOf(item: ReferencedItem, context: PlaceContext): string {
  if (item.kind === 'task') return context.index.get(item.listId)?.location ?? '';
  return pathText(pathOfNode(context.hierarchy, item.location.kind, item.location.id) ?? []);
}

export function toMentionOption(item: ReferencedItem, context: PlaceContext): MentionOption {
  return { kind: item.kind, ref: item.ref, title: itemTitleOf(item), location: itemLocationOf(item, context) };
}

export function toItemLinkTarget(item: ReferencedItem, context: PlaceContext): ItemLinkTarget {
  const base = { kind: item.kind, ref: item.ref, title: itemTitleOf(item), location: itemLocationOf(item, context) };
  return item.kind === 'task' ? { ...base, status: statusIn(context.index, item.listId, item.statusId, toStatusGroup(item.statusGroup)) } : base;
}
