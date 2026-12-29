import type { Status } from '#lib/model/base';

export type ReferenceOrigin = 'linked' | 'mentions' | 'mentioned_by';

export const REFERENCE_ORIGINS: readonly ReferenceOrigin[] = ['linked', 'mentions', 'mentioned_by'];

export interface ItemReferenceRow {
  kind: 'task' | 'doc';
  ref: string;
  title: string;
  location: string;
  status?: Status;
  origins: ReferenceOrigin[];
  linkId: string | null;
}

export interface MentionOption {
  kind: 'task' | 'doc';
  ref: string;
  title: string;
  location?: string;
}

export interface ItemLinkTarget {
  kind: 'task' | 'doc';
  ref: string;
  title: string;
  location: string;
  status?: Status;
}
