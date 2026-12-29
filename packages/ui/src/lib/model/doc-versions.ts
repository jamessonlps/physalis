import type { Actor } from '#lib/model/base';

export type DocVersionSource = 'baseline' | 'editor' | 'mcp' | 'brain' | 'restore' | 'undo';

export interface DocVersionChanges {
  added: number;
  removed: number;
  changed: number;
}

export interface DocVersionEntry {
  id: string;
  seq: number;
  source: DocVersionSource;
  label: string;
  authors: Actor[];
  createdAt: string;
  updatedAt: string;
  changes: DocVersionChanges;
  current: boolean;
  conversationId: string | null;
}

export interface DocVersionBlockText {
  id: string | null;
  markdown: string;
}

export interface DocVersionHunkView {
  id: string;
  kind: 'added' | 'removed' | 'changed';
  before: DocVersionBlockText[];
  after: DocVersionBlockText[];
}

export type DocVersionCompareMode = 'previous' | 'current';

export interface DocVersionDetail {
  version: DocVersionEntry;
  contentMd: string;
  compare: DocVersionCompareMode;
  comparedWith: string | null;
  hunks: DocVersionHunkView[];
}

export type DocVersionRefusal =
  | 'changed_after'
  | 'too_big'
  | 'doc_not_found'
  | 'doc_changed'
  | 'invalid_content'
  | 'text_not_found'
  | 'ambiguous_match'
  | 'apply_failed';

export type DocVersionRestoreTarget = { kind: 'version' } | { kind: 'hunk'; hunkId: string };

export type DocVersionRestoreState =
  | { kind: 'idle' }
  | { kind: 'restoring'; target: DocVersionRestoreTarget }
  | { kind: 'refused'; reason: DocVersionRefusal }
  | { kind: 'restored' };
