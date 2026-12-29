import type { PathSegment } from '#lib/model/base';
import type { DocNode } from '#lib/model/docs-attachments';

export interface ListNode {
  id: string;
  name: string;
  openCount: number;
  docs?: DocNode[];
}

export interface FolderNode {
  id: string;
  name: string;
  folders?: FolderNode[];
  lists: ListNode[];
  docs?: DocNode[];
}

export interface SpaceNode {
  id: string;
  name: string;
  folders: FolderNode[];
  lists: ListNode[];
  docs?: DocNode[];
}

export interface ListSummary {
  id: string;
  name: string;
  favorite: boolean;
  path: PathSegment[];
  openCount: number;
}

export interface ListOption {
  id: string;
  name: string;
  location: string;
}

export interface HierarchyTarget {
  kind: 'space' | 'folder' | 'list';
  id: string;
}

export type HierarchyMoveKind = HierarchyTarget['kind'] | 'doc';

export interface HierarchyPolicyChange {
  fromLocalOnly: boolean;
  toLocalOnly: boolean;
}

export interface HierarchyMoveTarget {
  parent: HierarchyTarget | null;
  beforeId: string | null;
  afterId: string | null;
}

export interface HierarchyMoveRequest extends HierarchyMoveTarget {
  kind: HierarchyMoveKind;
  id: string;
  policyChange: HierarchyPolicyChange | null;
}
