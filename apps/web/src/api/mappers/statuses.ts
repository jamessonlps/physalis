import { STATUS_TEMPLATES_BY_LOCALE, type ListStatusUsage } from '@physalis/contracts';
import { locale } from '@physalis/i18n';
import { compareText, type ListStatusItem, type StatusTemplate as UiStatusTemplate, type StatusListOption } from '@physalis/ui';

import { toStatusGroup, type HierarchyIndex } from './hierarchy';

export function toListStatusItems(items: readonly ListStatusUsage[]): ListStatusItem[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    color: item.color,
    group: toStatusGroup(item.group),
    taskCount: item.taskCount,
    archivedCount: item.archivedCount,
  }));
}

export function toStatusTemplates(): UiStatusTemplate[] {
  return STATUS_TEMPLATES_BY_LOCALE[locale].map((template) => ({
    id: template.id,
    name: template.name,
    statuses: template.statuses.map((status) => ({ name: status.name, color: status.color, group: toStatusGroup(status.group) })),
  }));
}

export function toStatusListOptions(index: HierarchyIndex, currentListId: string): StatusListOption[] {
  return [...index.values()]
    .filter((list) => list.id !== currentListId)
    .map((list) => ({
      id: list.id,
      name: list.name,
      path: list.location,
      statuses: list.statuses.map((status) => ({ name: status.name, color: status.color ?? 'gray', group: status.group })),
    }))
    .sort((a, b) => compareText(a.path, b.path));
}
