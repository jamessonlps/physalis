import { m } from '@physalis/i18n';

import type { Actor, PathSegment } from '#lib/model/base';
import type { HierarchyTarget } from '#lib/model/hierarchy';

export type SessionTarget = { kind: 'workspace' } | HierarchyTarget;

export interface SessionTargetPath {
  target: SessionTarget;
  path: PathSegment[];
}

export const SESSION_TARGETS_MAX = 20;

export type ConnectionScope = 'tasks:write' | 'attachments:write' | 'docs:write' | 'docs:archive' | 'structure:write';

export const CONNECTION_SCOPES: readonly ConnectionScope[] = ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'];

export const CONNECTION_SCOPE_LABEL: Record<ConnectionScope, string> = {
  'tasks:write': m.connections.scopeTasksWrite,
  'attachments:write': m.connections.scopeAttachmentsWrite,
  'docs:write': m.connections.scopeDocsWrite,
  'docs:archive': m.connections.scopeDocsArchive,
  'structure:write': m.connections.scopeStructureWrite,
};

export const CONNECTION_SCOPE_HELP: Record<ConnectionScope, string> = {
  'tasks:write': m.connections.scopeTasksWriteHelp,
  'attachments:write': m.connections.scopeAttachmentsWriteHelp,
  'docs:write': m.connections.scopeDocsWriteHelp,
  'docs:archive': m.connections.scopeDocsArchiveHelp,
  'structure:write': m.connections.scopeStructureWriteHelp,
};

export type AgentSessionState = 'open' | 'closed';

export const SESSION_WRITE_OPERATIONS = [
  'create_space',
  'create_folder',
  'create_list',
  'create_task',
  'update_task',
  'add_comment',
  'create_doc',
  'append_to_doc',
  'edit_doc',
  'create_tag',
  'add_tag',
  'remove_tag',
  'set_field_value',
  'create_checklist',
  'add_checklist_item',
  'update_checklist_item',
  'set_task_parent',
  'add_link',
  'remove_link',
  'set_recurrence',
  'add_reminder',
  'remove_reminder',
  'rename_space',
  'rename_folder',
  'rename_list',
  'rename_doc',
  'add_attachment',
  'remove_attachment',
  'archive_doc',
  'delete_doc',
  'restore_doc',
  'restore_doc_from_trash',
  'move_folder',
  'move_list',
  'move_doc',
  'reorder_space',
] as const;
export type SessionWriteOperation = (typeof SESSION_WRITE_OPERATIONS)[number];

export interface PeriodWriteTotal {
  operation: SessionWriteOperation;
  count: number;
}

export interface AgentSession {
  id: string;
  connectionId: string;
  name: string;
  agent: Actor;
  authorizedBy: Actor;
  state: AgentSessionState;
  startedAt: string;
  lastWriteAt: string;
  endedAt: string | null;
  totals: PeriodWriteTotal[];
}

export type UndoEffect = 'archive' | 'restore' | 'preserve' | 'conflict' | 'delete';

export type UndoItemKind = 'task' | 'comment' | 'doc' | 'space' | 'folder' | 'list';

export interface UndoImportItem {
  kind?: UndoItemKind;
  variant?: UndoItemVariant;
  ref: string;
  title: string;
  effect: UndoEffect;
  detail: string;
  note?: string | null;
}

export type UndoItemVariant = 'rename' | 'reminder-past' | 'lifecycle' | 'move' | 'text';

export type ConnectionKind = 'token' | 'oauth';

export interface ConnectionClient {
  name: string;
  redirectHost: string;
}

export interface OpenPeriod {
  id: string;
  startedAt: string;
  lastWriteAt: string;
}

export interface Connection {
  id: string;
  name: string;
  kind: ConnectionKind;
  client: ConnectionClient | null;
  agent: Actor;
  createdBy: Actor;
  scopes: ConnectionScope[];
  places: SessionTargetPath[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  openPeriod: OpenPeriod | null;
}

export interface AgentSessionChange {
  id: string;
  kind: 'space' | 'folder' | 'list' | 'task' | 'doc' | 'tag';
  action: 'created' | 'updated' | 'commented' | 'renamed' | 'archived' | 'trashed' | 'restored' | 'moved';
  ref: string | null;
  title: string;
  location: string;
  detail: string | null;
  at: string | null;
}

export interface AgentSessionTotals {
  created: number;
  updated: number;
  commented: number;
  renamed: number;
  archived: number;
  trashed: number;
  restored: number;
  moved: number;
}

export type CopyKind = 'token' | 'command' | 'config';

export type ConnectionValidity = 30 | 90 | 365 | null;

export interface NewConnectionInput {
  name: string;
  scopes: ConnectionScope[];
  places: SessionTarget[];
  expiresInDays: ConnectionValidity;
}

export interface ConnectionEdit {
  name: string;
  scopes: ConnectionScope[];
  places: SessionTarget[];
}

export interface CreatedConnection {
  connection: Connection;
  secret: string;
}

export interface AuthorizeAppClient {
  name: string;
  redirectHost: string;
  local: boolean;
}

export interface AuthorizeAppRequest {
  client: AuthorizeAppClient;
  requestedScopes: ConnectionScope[];
}

export type AuthorizeAppError = 'request-expired' | 'invalid-client' | 'invalid-request';

export interface AuthorizeAppInput {
  name: string;
  scopes: ConnectionScope[];
  places: SessionTarget[];
}
