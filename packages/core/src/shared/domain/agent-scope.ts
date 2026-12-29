import { SESSION_WRITE_OPERATIONS, type AgentRoot, type ConnectionScope, type SessionWriteOperation } from '@physalis/contracts';

export const AGENT_WRITES_OUTSIDE_HISTORY = ['propose_plan', 'begin_import', 'record_import_note', 'finish_import'] as const;

export const AGENT_WRITES = [...SESSION_WRITE_OPERATIONS, ...AGENT_WRITES_OUTSIDE_HISTORY] as const;
export type AgentWriteName = SessionWriteOperation | (typeof AGENT_WRITES_OUTSIDE_HISTORY)[number];

export type WriteScopes = readonly [ConnectionScope, ...ConnectionScope[]];

export const SCOPE_OF_WRITE: Readonly<Record<AgentWriteName, WriteScopes>> = {
  create_space: ['structure:write'],
  create_folder: ['structure:write'],
  create_list: ['structure:write'],
  create_task: ['tasks:write'],
  update_task: ['tasks:write'],
  add_comment: ['tasks:write'],
  create_doc: ['docs:write'],
  append_to_doc: ['docs:write'],
  edit_doc: ['docs:write'],
  create_tag: ['tasks:write'],
  add_tag: ['tasks:write'],
  remove_tag: ['tasks:write'],
  set_field_value: ['tasks:write'],
  create_checklist: ['tasks:write'],
  add_checklist_item: ['tasks:write'],
  update_checklist_item: ['tasks:write'],
  set_task_parent: ['tasks:write'],
  add_link: ['tasks:write'],
  remove_link: ['tasks:write'],
  set_recurrence: ['tasks:write'],
  add_reminder: ['tasks:write'],
  remove_reminder: ['tasks:write'],
  rename_space: ['structure:write'],
  rename_folder: ['structure:write'],
  rename_list: ['structure:write'],
  rename_doc: ['docs:write'],
  add_attachment: ['attachments:write'],
  remove_attachment: ['attachments:write'],
  archive_doc: ['docs:archive'],
  delete_doc: ['docs:archive'],
  restore_doc: ['docs:archive'],
  restore_doc_from_trash: ['docs:archive'],
  move_folder: ['structure:write'],
  move_list: ['structure:write'],
  move_doc: ['structure:write'],
  reorder_space: ['structure:write'],
  propose_plan: ['tasks:write'],
  begin_import: ['tasks:write', 'docs:write'],
  record_import_note: ['tasks:write', 'docs:write'],
  finish_import: ['tasks:write', 'docs:write'],
};

export function scopesOfWrite(write: AgentWriteName): WriteScopes {
  return SCOPE_OF_WRITE[write];
}

export function missingScopeOf(granted: readonly ConnectionScope[], required: WriteScopes): ConnectionScope | null {
  return required.some((scope) => granted.includes(scope)) ? null : required[0];
}

export interface TargetChain {
  readonly spaceId: string | null;
  readonly folderIds: readonly string[];
  readonly listId: string | null;
}

export const WORKSPACE_LEVEL: TargetChain = { spaceId: null, folderIds: [], listId: null };

export function chainIds(chain: TargetChain): string[] {
  return [chain.spaceId, ...chain.folderIds, chain.listId].filter((id) => id !== null);
}

export function rootContains(root: AgentRoot, chain: TargetChain): boolean {
  switch (root.kind) {
    case 'workspace':
      return true;
    case 'space':
      return chain.spaceId === root.id;
    case 'folder':
      return chain.folderIds.includes(root.id);
    case 'list':
      return chain.listId === root.id;
  }
}

export function placesContain(places: readonly AgentRoot[], chain: TargetChain): boolean {
  return places.some((place) => rootContains(place, chain));
}

export type RootContainers = Readonly<Record<'spaceId' | 'folderId' | 'listId', string | null>>;

export function rootContainers(root: AgentRoot): RootContainers {
  return {
    spaceId: root.kind === 'space' ? root.id : null,
    folderId: root.kind === 'folder' ? root.id : null,
    listId: root.kind === 'list' ? root.id : null,
  };
}

export function rootFromContainers(row: RootContainers): { kind: 'workspace' } | { kind: 'space' | 'folder' | 'list'; id: string } {
  if (row.spaceId !== null) return { kind: 'space', id: row.spaceId };
  if (row.folderId !== null) return { kind: 'folder', id: row.folderId };
  if (row.listId !== null) return { kind: 'list', id: row.listId };
  return { kind: 'workspace' };
}
