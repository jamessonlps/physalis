import { ListSessionWritesOutput, type SessionWrite, type HierarchyOutput } from '@physalis/contracts';
import type { AgentSessionChange, AgentSessionTotals } from '@physalis/ui';

import { pathText } from '../presenters/paths';
import { changePhrase, type SessionWritesContext } from '../presenters/session-writes';
import { pathOfNode } from './hierarchy';

export function nextWritesPageOf(page: ListSessionWritesOutput): string | null {
  return page.nextCursor;
}

export function locationOf(target: SessionWrite['target'], hierarchy: HierarchyOutput): string {
  const ancestor =
    (target.kind === 'task' || target.kind === 'doc') && target.listId !== null
      ? ({ kind: 'list', id: target.listId } as const)
      : (target.kind === 'list' || target.kind === 'doc' || target.kind === 'folder') && target.folderId !== null
        ? ({ kind: 'folder', id: target.folderId } as const)
        : (target.kind === 'list' || target.kind === 'folder' || target.kind === 'doc') && target.spaceId !== null
          ? ({ kind: 'space', id: target.spaceId } as const)
          : null;
  if (ancestor === null) return '';
  const path = pathOfNode(hierarchy, ancestor.kind, ancestor.id);
  return path === null ? '' : pathText(path);
}

const ACTION_OF: Record<SessionWrite['operation'], AgentSessionChange['action']> = {
  create_space: 'created',
  create_folder: 'created',
  create_list: 'created',
  create_task: 'created',
  update_task: 'updated',
  add_comment: 'commented',
  create_doc: 'created',
  append_to_doc: 'updated',
  edit_doc: 'updated',
  create_tag: 'created',
  add_tag: 'updated',
  remove_tag: 'updated',
  set_field_value: 'updated',
  create_checklist: 'updated',
  add_checklist_item: 'updated',
  update_checklist_item: 'updated',
  set_task_parent: 'updated',
  add_link: 'updated',
  remove_link: 'updated',
  set_recurrence: 'updated',
  add_reminder: 'updated',
  remove_reminder: 'updated',
  add_attachment: 'updated',
  remove_attachment: 'updated',
  rename_space: 'renamed',
  rename_folder: 'renamed',
  rename_list: 'renamed',
  rename_doc: 'renamed',
  archive_doc: 'archived',
  delete_doc: 'trashed',
  restore_doc: 'restored',
  restore_doc_from_trash: 'restored',
  move_folder: 'moved',
  move_list: 'moved',
  move_doc: 'moved',
  reorder_space: 'moved',
};

export function toSessionChange(write: SessionWrite, context: SessionWritesContext): AgentSessionChange {
  return {
    id: write.id,
    kind: write.target.kind,
    action: ACTION_OF[write.operation],
    ref: write.target.ref,
    title: write.target.name,
    location: locationOf(write.target, context.hierarchy),
    detail: changePhrase(write, context),
    at: write.createdAt,
  };
}

export function toSessionChanges(pages: readonly ListSessionWritesOutput[], context: SessionWritesContext): AgentSessionChange[] {
  const seen = new Set<string>();
  const changes: AgentSessionChange[] = [];
  for (const page of pages) {
    for (const write of page.items) {
      if (seen.has(write.id)) continue;
      seen.add(write.id);
      changes.push(toSessionChange(write, context));
    }
  }
  return changes;
}

export function sessionTotalsOf(pages: readonly ListSessionWritesOutput[]): AgentSessionTotals {
  const totals: AgentSessionTotals = { created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 };
  for (const { operation, count } of pages[0]?.totals ?? []) totals[ACTION_OF[operation]] += count;
  return totals;
}
