import { useState } from 'react';

import type { CategoryColor, Status, StatusGroup, TaskGroup } from '#lib/domain';
import {
  orderedStatuses,
  previewReplacement,
  statusesOfGroup,
  type ListStatusItem,
  type StatusDraft,
  type StatusEditorOptions,
  type StatusListOption,
  type StatusPlace,
  type StatusTemplate,
} from '#lib/statuses';

import { sampleGroups } from './tasks';

function draft(name: string, color: CategoryColor, group: StatusGroup): StatusDraft {
  return { name, color, group };
}

export const statusTemplates: StatusTemplate[] = [
  {
    id: 'default',
    name: 'Default',
    statuses: [draft('To do', 'gray', 'not-started'), draft('In progress', 'blue', 'active'), draft('Done', 'green', 'closed')],
  },
  {
    id: 'content-to-video',
    name: 'Video content',
    statuses: [
      draft('Idea', 'gray', 'not-started'),
      draft('Script', 'purple', 'active'),
      draft('Recording', 'orange', 'active'),
      draft('Editing', 'yellow', 'active'),
      draft('Review', 'pink', 'active'),
      draft('Scheduled', 'teal', 'active'),
      draft('Published', 'green', 'closed'),
    ],
  },
  {
    id: 'kanban',
    name: 'Kanban',
    statuses: [
      draft('Backlog', 'gray', 'not-started'),
      draft('To do', 'brown', 'not-started'),
      draft('In progress', 'blue', 'active'),
      draft('In review', 'purple', 'active'),
      draft('Done', 'green', 'closed'),
    ],
  },
];

const kanban = statusTemplates[2]?.statuses ?? [];
const contentValue = statusTemplates[1]?.statuses ?? [];

export const statusSourceLists: StatusListOption[] = [
  { id: 'l-channel', name: 'YouTube channel', path: 'Personal › Content › YouTube channel', statuses: contentValue },
  { id: 'l-sprint', name: 'Sprint', path: 'Physalis › v0.1 › Sprint', statuses: kanban },
  { id: 'l-interface', name: 'Interface', path: 'Physalis › v0.0 › Interface', statuses: statusTemplates[0]?.statuses ?? [] },
];

function item(
  id: string,
  name: string,
  color: CategoryColor,
  group: StatusGroup,
  taskCount: number,
  archivedCount = 0,
): ListStatusItem {
  return { id, name, color, group, taskCount, archivedCount };
}

export const backendStatusItems: ListStatusItem[] = [
  item('s-todo', 'To do', 'gray', 'not-started', 2),
  item('s-doing', 'In progress', 'orange', 'active', 2),
  item('s-review', 'In review', 'purple', 'active', 1),
  item('s-done', 'Done', 'green', 'closed', 2, 3),
];

export const videoStatusItems: ListStatusItem[] = [
  item('v-idea', 'Idea', 'gray', 'not-started', 4),
  item('v-script', 'Script', 'purple', 'active', 12),
  item('v-recording', 'Recording', 'orange', 'active', 3, 1),
  item('v-edit', 'Editing', 'yellow', 'active', 2),
  item('v-review', 'Review', 'pink', 'active', 0),
  item('v-scheduled', 'Scheduled', 'teal', 'active', 1),
  item('v-published', 'Published', 'green', 'closed', 9, 2),
];

export function toStatus(statusItem: ListStatusItem): Status {
  return { id: statusItem.id, name: statusItem.name, group: statusItem.group, color: statusItem.color };
}

export function coloredGroups(items: readonly ListStatusItem[]): TaskGroup[] {
  return items.map((statusItem) => {
    const status = toStatus(statusItem);
    const tasks = sampleGroups.find((group) => group.status.id === statusItem.id)?.tasks ?? [];
    return { status, tasks: tasks.map((task) => ({ ...task, status })) };
  });
}

let demoId = 0;

function insertAt(list: ListStatusItem[], moved: ListStatusItem, place: StatusPlace): ListStatusItem[] {
  const rest = list.filter((entry) => entry.id !== moved.id);
  const group = statusesOfGroup(rest, moved.group);
  const before = group.find((entry) => entry.id === place.beforeStatusId);
  const after = group.find((entry) => entry.id === place.afterStatusId);
  const lastOfGroup = group[group.length - 1];
  const index = before
    ? rest.indexOf(before) + 1
    : after
      ? rest.indexOf(after)
      : lastOfGroup
        ? rest.indexOf(lastOfGroup) + 1
        : rest.length;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
}

export function useStatusEditorDemo(initial: readonly ListStatusItem[], extra: Partial<StatusEditorOptions> = {}): StatusEditorOptions {
  const [statuses, setStatuses] = useState<ListStatusItem[]>(() => orderedStatuses(initial));
  return {
    statuses,
    templates: statusTemplates,
    lists: statusSourceLists,
    onCreate: (input) => {
      demoId += 1;
      const created = item(`new-${String(demoId)}`, input.name, input.color, input.group, 0);
      setStatuses((current) => orderedStatuses([...current, created]));
    },
    onUpdate: (id, changes) => {
      setStatuses((current) => {
        const target = current.find((entry) => entry.id === id);
        if (!target) return current;
        const updated = { ...target, ...changes };
        if (changes.group !== undefined && changes.group !== target.group) {
          return orderedStatuses([...current.filter((entry) => entry.id !== id), updated]);
        }
        return current.map((entry) => (entry.id === id ? updated : entry));
      });
    },
    onReorder: (id, place) => {
      setStatuses((current) => {
        const moved = current.find((entry) => entry.id === id);
        return moved ? orderedStatuses(insertAt(current, moved, place)) : current;
      });
    },
    onDelete: (id, targetStatusId) => {
      setStatuses((current) => {
        const gone = current.find((entry) => entry.id === id);
        return current
          .filter((entry) => entry.id !== id)
          .map((entry) =>
            gone && entry.id === targetStatusId
              ? { ...entry, taskCount: entry.taskCount + gone.taskCount, archivedCount: entry.archivedCount + gone.archivedCount }
              : entry,
          );
      });
    },
    onReplace: (source) => {
      const drafts =
        source.kind === 'template'
          ? statusTemplates.find((entry) => entry.id === source.templateId)?.statuses
          : statusSourceLists.find((entry) => entry.id === source.listId)?.statuses;
      if (!drafts) return;
      setStatuses((current) => {
        const preview = previewReplacement(current, drafts);
        if (!preview.ok) return current;
        const kept = new Map(preview.kept.map((entry) => [`${entry.group}:${entry.name.toLowerCase()}`, entry]));
        const rebuilt = drafts.map((entry, index) => {
          const same = kept.get(`${entry.group}:${entry.name.toLowerCase()}`);
          return { ...(same ?? item(`model-${String(index)}`, entry.name, entry.color, entry.group, 0)), color: entry.color, name: entry.name };
        });
        for (const move of preview.moves) {
          const target = rebuilt.find((entry) => entry.group === move.to.group && entry.name === move.to.name);
          if (target) {
            target.taskCount += move.taskCount;
            target.archivedCount += move.archivedCount;
          }
        }
        return orderedStatuses(rebuilt);
      });
    },
    ...extra,
  };
}
