import { m } from '@physalis/i18n';

import type { Actor, PathSegment, Status } from '#lib/model/base';
import type { Tag } from '#lib/model/task-content';

export type DependencyKind = 'blocked-by' | 'blocks' | 'related';

export const DEPENDENCY_KINDS: readonly DependencyKind[] = ['blocked-by', 'blocks', 'related'];

export const DEPENDENCY_KIND_LABEL: Record<DependencyKind, string> = {
  'blocked-by': m.docs.dependencyBlockedBy,
  blocks: m.docs.dependencyBlocks,
  related: m.docs.dependencyRelated,
};

export interface TaskLinkTarget {
  ref: string;
  title: string;
  status: Status;
  location: string;
}

export interface TaskDependency {
  id: string;
  kind: DependencyKind;
  task: TaskLinkTarget;
}

export type DependencyChange = { kind: 'add'; link: DependencyKind; ref: string } | { kind: 'remove'; id: string };

export type AttachmentStatus = 'uploading' | 'ready' | 'failed';

export interface Attachment {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  status: AttachmentStatus;
  progress: number;
  error: string | null;
  uploadedBy: Actor;
  at: string;
  previewUrl: string | null;
  downloadUrl?: string | null;
}

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface ItemSource {
  system: 'obsidian';
  vault: string;
  path: string;
  importedAt: string;
}

export interface DocNode {
  id: string;
  title: string;
}

export interface DocEditor {
  actor: Actor;
  since: string;
}

export interface DocSummary {
  id: string;
  title: string;
  location: PathSegment[];
  excerpt: string;
  updatedAt: string;
  updatedBy: Actor;
  editors: DocEditor[];
  source: ItemSource | null;
  wordCount: number;
}

export interface DocDetail extends DocSummary {
  contentMd: string;
  createdBy: Actor;
  createdAt: string;
  tags: Tag[];
  attachments: Attachment[];
}

export interface ImportedNote {
  id: string;
  title: string;
  vaultPath: string;
  kind: 'doc' | 'task';
  status: 'imported' | 'failed';
  targetId: string | null;
  location: string | null;
  tags: string[];
  unresolvedLinks: number;
  error: string | null;
}

export interface UnresolvedLink {
  id: string;
  target: string;
  fromTitle: string;
  fromPath: string;
  suggestion: string | null;
}

export interface ObsidianImport {
  vault: string;
  session: string;
  agent: Actor;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  notes: ImportedNote[];
  unresolvedLinks: UnresolvedLink[];
}
